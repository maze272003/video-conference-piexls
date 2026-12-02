package httpapi

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"tilework/internal/authz"
	"tilework/internal/media"
	"tilework/internal/store"
	"tilework/internal/world"
)

// Meeting recording endpoints (roadmap §2.1). Recordings target one meeting-room area's
// SFU room, are started/stopped by room moderators, and are finalized by the egress
// poll. The world owns consent awareness (banner frames); this file owns rows, files
// and the egress calls. Everything here is metadata: never message or audio content.

const egressPollEvery = 5 * time.Second

func (s *Server) recordingEnabled() bool {
	return s.media != nil && s.media.Enabled() && s.cfg.EgressDir != ""
}

// recordingFile is the absolute path of one recording's file inside EGRESS_DIR.
func (s *Server) recordingFile(name string) string {
	return filepath.Join(s.cfg.EgressDir, filepath.Base(name))
}

// listRoomTranscripts: the meeting view Transcript tab backfill (roadmap section 2.2).
// View-gated: whoever can be in the room can read what was said there.
func (s *Server) listRoomTranscripts(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok || !perms.View {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
		return
	}
	lines, err := s.st.RoomTranscripts(r.Context(), ws.ID, areaID, 50)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"lines": lines})
}

// startRecording: roomPerms.Moderate + a live room group (the SFU room must exist or
// the egress start fails), then a running row and the world's consent broadcast.
func (s *Server) startRecording(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
		return
	}
	if !perms.Moderate {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "moderator only"})
		return
	}
	if !s.recordingEnabled() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "recording is not configured on this server"})
		return
	}
	if !s.recLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	se, serr := s.session(r)
	if serr != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	wd := s.worldIfLoaded(ws.ID)
	if wd == nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "no live meeting in this room"})
		return
	}
	// one running recording per room area
	if rows, err := s.st.RecordingsForRoom(r.Context(), ws.ID, areaID, 10); err == nil {
		for _, row := range rows {
			if row.Status == store.RecRunning {
				writeJSON(w, http.StatusConflict, map[string]string{"error": "already recording"})
				return
			}
		}
	}
	name := s.recordingFile("rec-o" + strconv.FormatInt(ws.ID, 10) + "-" + strconv.FormatInt(time.Now().UnixNano(), 10) + "-" + sanitizeFileToken(areaID) + ".mp4")
	ectx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	egressID, err := s.media.StartEgress(ectx, wd.MediaPrefix()+".r."+areaID, name)
	cancel()
	if err != nil {
		// the egress backend (compose egress + redis) is down or unreachable: this is an
		// infrastructure failure, not a missing meeting — the live-room gate above already
		// answered 409 for the genuinely-empty case (review: honest error mapping)
		s.log.Warn("egress start", "office", ws.ID, "room", areaID, "err", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "recording backend unavailable"})
		return
	}
	id, err := s.st.CreateRecording(r.Context(), ws.OrgID, ws.ID, areaID, wd.MediaPrefix()+".r."+areaID, egressID, az.UserID, time.Now().Unix())
	if errors.Is(err, store.ErrRecRunning) {
		s.stopEgressBestEffort(areaID, egressID) // a concurrent start won the unique index
		writeJSON(w, http.StatusConflict, map[string]string{"error": "already recording"})
		return
	}
	if err != nil {
		s.log.Error("create recording", "err", err)
		s.stopEgressBestEffort(areaID, egressID)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if !wd.RecordingStart(r.Context(), world.RecState{ID: id, AreaID: areaID, By: uint32(az.UserID), Name: se.Name, Since: time.Now()}) {
		// the room group dissolved between the check and now: undo, do not record
		_ = s.st.DeleteRecording(r.Context(), id)
		s.stopEgressBestEffort(areaID, egressID)
		wd.RecordingStopIf(r.Context(), areaID, id, world.RecReasonStop) // never leave a dangling banner id
		writeJSON(w, http.StatusConflict, map[string]string{"error": "no live meeting in this room"})
		return
	}
	s.auditOrg(r, ws.OrgID, az.UserID, "room.rec.start", 0, areaID, "rec="+strconv.FormatInt(id, 10))
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "status": store.RecRunning})
}

// stopRecording: moderator stop. The row stays running until the poll sees the finalized
// file (one finalization path for user stops, empty rooms and failures alike).
func (s *Server) stopRecording(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
		return
	}
	if !perms.Moderate {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "moderator only"})
		return
	}
	if !s.recLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	rec, ok := s.recordingFromRoute(w, r, ws, areaID)
	if !ok {
		return
	}
	if rec.Status != store.RecRunning {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "recording is not running"})
		return
	}
	ectx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	err := s.media.StopEgress(ectx, rec.AreaID, rec.EgressID)
	cancel()
	if err != nil && !media.IsEgressNotFound(err) {
		s.log.Warn("egress stop", "rec", rec.ID, "err", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "recording backend unavailable"})
		return
	}
	if wd := s.worldIfLoaded(ws.ID); wd != nil {
		wd.RecordingStop(r.Context(), areaID, world.RecReasonStop)
	}
	s.auditOrg(r, ws.OrgID, az.UserID, "room.rec.stop", 0, areaID, "rec="+strconv.FormatInt(rec.ID, 10))
	writeJSON(w, http.StatusOK, map[string]any{"id": rec.ID, "status": "stopping"})
}

// listRoomRecordings: room View permission; running and finalized rows for one room.
func (s *Server) listRoomRecordings(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok || !perms.View {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
		return
	}
	rows, err := s.st.RecordingsForRoom(r.Context(), ws.ID, areaID, 50)
	if err != nil {
		s.log.Error("list recordings", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recordings": recordingListJSON(rows, true)})
}

// recordingMedia: Range-streamed playback of a completed recording. The path comes from
// the DB row only (never the request). Authz: room View while the room exists; plain org
// membership afterwards (the archived-room fallback, plan §2.1).
func (s *Server) recordingMedia(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	rec, ok := s.recordingFromRoute(w, r, ws, r.PathValue("room"))
	if !ok {
		return
	}
	if !s.recordingPlaybackAllowed(r, ws, az, rec) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "no access to this recording"})
		return
	}
	s.serveRecordingFile(w, r, rec)
}

// orgRecordingMedia: the org-level playback route for recordings whose workspace is
// archived (wsRef answers 404 for those, so the room route cannot resolve them). The
// member fallback applies ONLY to rooms that no longer exist on the workspace map; a
// restricted room's audio stays restricted (admin/owner or room View otherwise).
func (s *Server) orgRecordingMedia(w http.ResponseWriter, r *http.Request) {
	org, se, role, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	id, perr := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if perr != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid recording"})
		return
	}
	rec, err := s.st.RecordingByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || rec.OrgID != org.ID {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such recording"})
		return
	}
	if err != nil {
		s.log.Error("recording lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if role != "owner" && role != "admin" && !s.archivedRoomPlayback(r, org.ID, se.UserID, rec) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "no access to this recording"})
		return
	}
	s.serveRecordingFile(w, r, rec)
}

// archivedRoomPlayback reports whether a plain member may play this recording through
// the org route: only when the area is gone from its workspace's map (a true archive —
// the documented fallback) or they still hold room View on it.
func (s *Server) archivedRoomPlayback(r *http.Request, orgID, userID int64, rec *store.Recording) bool {
	ws, err := s.st.ResolveWorkspace(r.Context(), orgID, strconv.FormatInt(rec.OfficeID, 10))
	if err != nil {
		return false
	}
	for _, a := range ws.MapAreas() {
		if a.ID == rec.AreaID {
			az, aerr := authz.New(r.Context(), s.st, userID, orgID)
			if aerr != nil {
				return false
			}
			perms, ok := s.roomPerms(r.Context(), ws, az, rec.AreaID, userID)
			return ok && perms.View
		}
	}
	return true // the room is gone: org membership is the documented fallback
}

func (s *Server) recordingPlaybackAllowed(r *http.Request, ws *store.Workspace, az *authz.Ctx, rec *store.Recording) bool {
	for _, a := range ws.MapAreas() {
		if a.ID == rec.AreaID {
			perms, ok := s.roomPerms(r.Context(), ws, az, rec.AreaID, az.UserID)
			return ok && perms.View
		}
	}
	// the area is gone (archived room): org membership is the documented fallback
	return orgMemberOrAbove(az.OrgRole)
}

func orgMemberOrAbove(orgRole string) bool {
	return orgRole == "member" || orgRole == "admin" || orgRole == "owner"
}

func (s *Server) serveRecordingFile(w http.ResponseWriter, r *http.Request, rec *store.Recording) {
	if rec.Status != store.RecCompleted || rec.FilePath == "" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "recording is not ready"})
		return
	}
	f, err := os.Open(s.recordingFile(rec.FilePath))
	if err != nil {
		s.log.Error("open recording", "rec", rec.ID, "err", err)
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "recording file missing"})
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.IsDir() {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "recording file missing"})
		return
	}
	w.Header().Set("Content-Type", "audio/mp4")
	http.ServeContent(w, r, "recording-"+strconv.FormatInt(rec.ID, 10)+".mp4", fi.ModTime(), f)
}

// recordingFromRoute resolves {recording} within the routed workspace+room, refusing
// foreign rows as 404.
func (s *Server) recordingFromRoute(w http.ResponseWriter, r *http.Request, ws *store.Workspace, areaID string) (*store.Recording, bool) {
	id, perr := strconv.ParseInt(r.PathValue("recording"), 10, 64)
	if perr != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid recording"})
		return nil, false
	}
	rec, err := s.st.RecordingByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || (err == nil && (rec.OfficeID != ws.ID || rec.AreaID != areaID)) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such recording"})
		return nil, false
	}
	if err != nil {
		s.log.Error("recording lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, false
	}
	return rec, true
}

// listOrgRecordings: org owners/admins only — the list names every room, including
// restricted ones (metadata stays behind the admin gate; members keep playback of
// archived rooms through the org media route).
func (s *Server) listOrgRecordings(w http.ResponseWriter, r *http.Request) {
	org, _, role, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	if role != "owner" && role != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	rows, err := s.st.RecordingsForOrg(r.Context(), org.ID, 100)
	if err != nil {
		s.log.Error("list recordings", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recordings": recordingListJSON(rows, false)})
}

// deleteRecording: org admin; stops a still-running egress instead of waiting for the
// empty-room timeout, removes the file and the row.
func (s *Server) deleteRecording(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	if role, _ := s.st.OrgRole(r.Context(), org.ID, se.UserID); role != "owner" && role != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	id, perr := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if perr != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid recording"})
		return
	}
	rec, err := s.st.RecordingByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || (err == nil && rec.OrgID != org.ID) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such recording"})
		return
	}
	if err != nil {
		s.log.Error("recording lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if rec.Status == store.RecRunning {
		ectx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		err := s.media.StopEgress(ectx, rec.AreaID, rec.EgressID)
		cancel()
		if err != nil && !media.IsEgressNotFound(err) {
			s.log.Warn("egress stop", "rec", rec.ID, "err", err)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "recording backend unavailable"})
			return
		}
		if wd := s.worldIfLoaded(rec.OfficeID); wd != nil {
			wd.RecordingStop(r.Context(), rec.AreaID, world.RecReasonStop)
		}
	}
	if rec.FilePath != "" {
		if err := os.Remove(s.recordingFile(rec.FilePath)); err != nil && !os.IsNotExist(err) {
			s.log.Error("remove recording file", "rec", rec.ID, "err", err)
		}
	}
	if err := s.st.DeleteRecording(r.Context(), rec.ID); err != nil {
		s.log.Error("delete recording", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, org.ID, se.UserID, "org.rec.delete", 0, rec.AreaID, "rec="+strconv.FormatInt(rec.ID, 10))
	writeJSON(w, http.StatusOK, map[string]any{"deleted": rec.ID})
}

// ---- lifecycle: the poll and the janitor ----

// pollEgress finalizes running recordings by watching their egress. After a restart it
// re-adopts still-active egress ids (dispatch runs SFU-side, without this app) and marks
// rows failed only when the SFU no longer knows them.
func (s *Server) pollEgress(ctx context.Context) {
	t := time.NewTicker(egressPollEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.pollEgressOnce(ctx)
		}
	}
}

func (s *Server) pollEgressOnce(ctx context.Context) {
	if !s.recordingEnabled() {
		return
	}
	rows, err := s.st.RunningRecordings(ctx, 100)
	if err != nil {
		s.log.Error("running recordings", "err", err)
		return
	}
	// worlds' active recording state, loaded once per pass (dropped-end detection)
	active := map[int64]map[string]int64{}
	for _, rec := range rows {
		if _, ok := active[rec.OfficeID]; !ok {
			if wd := s.worldIfLoaded(rec.OfficeID); wd != nil {
				if m, err := wd.Recordings(ctx); err == nil {
					active[rec.OfficeID] = m
				} else {
					active[rec.OfficeID] = map[string]int64{}
				}
			} else {
				active[rec.OfficeID] = nil // office idle: no world to ask
			}
		}
	}
	for _, rec := range rows {
		ectx, cancel := context.WithTimeout(ctx, 5*time.Second)
		info, err := s.media.GetEgress(ectx, rec.AreaID, rec.EgressID)
		cancel()
		if err != nil {
			// the SFU no longer knows this egress (restart, redis flush): fail the row
			if media.IsEgressNotFound(err) {
				s.finalizeRecording(ctx, rec, store.RecFailed, "", 0, "egress no longer known to the media server")
				continue
			}
			s.log.Warn("egress poll", "rec", rec.ID, "err", err)
			continue
		}
		switch info.Status {
		case media.EgressComplete:
			file, size := "", int64(0)
			if len(info.Files) > 0 {
				file, size = filepath.Base(info.Files[0].Filename), info.Files[0].Size
			}
			s.finalizeRecording(ctx, rec, store.RecCompleted, file, size, "")
		case media.EgressNotFound:
			// the SFU no longer knows this egress (restart, redis flush): fail the row
			s.finalizeRecording(ctx, rec, store.RecFailed, "", 0, "egress no longer known to the media server")
		case media.EgressFailed:
			msg := "egress failed"
			if info.Error != "" {
				msg = info.Error
			}
			s.finalizeRecording(ctx, rec, store.RecFailed, "", 0, msg)
		case media.EgressActive:
			// Dropped-end detection (queue overflow on a degraded path): the world forgot
			// this recording but the egress still runs — nobody would ever see a banner
			// again. Rows younger than the sweep grace are skipped: a start between the
			// row insert and the world event must not be swept away.
			if m := active[rec.OfficeID]; m != nil {
				if _, known := m[rec.AreaID]; !known && time.Now().Unix()-rec.StartedAt > int64(2*egressPollEvery.Seconds()) {
					s.finalizeRecording(ctx, rec, store.RecFailed, "", 0, "recording state was lost (server degraded); stopped for consent")
				}
			}
		}
	}
}

// finalizeRecording ends a row exactly once and clears the world state for THAT
// recording id only (a newer recording in the same area is never touched).
func (s *Server) finalizeRecording(ctx context.Context, rec store.Recording, status, file string, size int64, errMsg string) {
	if err := s.st.FinishRecording(ctx, rec.ID, status, time.Now().Unix(), file, size, errMsg); err != nil {
		s.log.Error("finish recording", "rec", rec.ID, "err", err)
		return
	}
	if wd := s.worldIfLoaded(rec.OfficeID); wd != nil {
		wd.RecordingStopIf(ctx, rec.AreaID, rec.ID, world.RecReasonEnd)
	}
	if status != store.RecCompleted {
		// a failed egress may still hold the SFU room open: ask it to stop
		s.stopEgressBestEffort(rec.AreaID, rec.EgressID)
	}
}

// finishEndedRecording finalizes the row of a recording the world ended (area or access
// change on reload). It targets the row by id: a delayed event must never stop a newer
// recording that started in the same area afterwards.
func (s *Server) finishEndedRecording(ctx context.Context, e recEnd) {
	rec, err := s.st.RecordingByID(ctx, e.recID)
	if errors.Is(err, store.ErrNotFound) {
		return
	}
	if err != nil {
		s.log.Error("recording lookup", "err", err)
		return
	}
	if rec.Status != store.RecRunning || rec.OfficeID != e.office {
		return
	}
	ectx, cancel := context.WithTimeout(ctx, 5*time.Second)
	stopErr := s.media.StopEgress(ectx, rec.AreaID, rec.EgressID)
	info, infoErr := s.media.GetEgress(ectx, rec.AreaID, rec.EgressID)
	cancel()
	if stopErr != nil && !media.IsEgressNotFound(stopErr) {
		s.log.Warn("egress stop on area end", "rec", rec.ID, "err", stopErr)
	}
	status, file, size := store.RecEnded, "", int64(0)
	if infoErr == nil && info.Status == media.EgressComplete && len(info.Files) > 0 {
		status, file, size = store.RecCompleted, filepath.Base(info.Files[0].Filename), info.Files[0].Size
	}
	if err := s.st.FinishRecording(ctx, rec.ID, status, time.Now().Unix(), file, size, "the room or its access changed"); err != nil {
		s.log.Error("finish recording", "rec", rec.ID, "err", err)
	}
	if err := s.st.Audit(ctx, rec.OrgID, rec.OfficeID, 0, "room.rec.end", 0, rec.AreaID, "reason="+e.reason); err != nil {
		s.log.Error("audit action", "err", err)
	}
}

// stopEgressBestEffort cleans up an egress whose row could not be created.
func (s *Server) stopEgressBestEffort(areaID, egressID string) {
	if s.media == nil || !s.media.Enabled() {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := s.media.StopEgress(ctx, areaID, egressID); err != nil {
		s.log.Warn("egress cleanup", "err", err)
	}
}

// janitor runs the retention cleaners (recordings, transcripts) plus the previously
// dead PurgeExpiredSessions (plan §5): one ticker, bounded work per pass.
func (s *Server) janitor(ctx context.Context) {
	t := time.NewTicker(10 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.janitorOnce(ctx)
		}
	}
}

func (s *Server) janitorOnce(ctx context.Context) {
	if err := s.st.PurgeExpiredSessions(ctx); err != nil {
		s.log.Error("purge sessions", "err", err)
	}
	cutoff := time.Now().AddDate(0, 0, -s.cfg.RecordingRetentionDays).Unix()
	rows, err := s.st.ExpiredRecordings(ctx, cutoff, 200)
	if err != nil {
		s.log.Error("expired recordings", "err", err)
		return
	}
	for _, rec := range rows {
		if rec.FilePath != "" {
			if err := os.Remove(s.recordingFile(rec.FilePath)); err != nil && !os.IsNotExist(err) {
				s.log.Error("remove recording file", "rec", rec.ID, "err", err)
				continue // keep the row while the file is stuck; retry next pass
			}
		}
		if err := s.st.DeleteRecording(ctx, rec.ID); err != nil {
			s.log.Error("delete recording", "err", err)
		}
	}
	if _, err := s.st.DB.ExecContext(ctx, `DELETE FROM transcripts WHERE ts<?`, time.Now().AddDate(0, 0, -s.cfg.TranscriptRetentionDays).UnixMilli()); err != nil {
		s.log.Error("purge transcripts", "err", err)
	}

	// running rows older than a day are stale (SFU unreachable past their poll):
	// fail them so the per-area recording slot frees up instead of locking forever
	if rows, rerr := s.st.DB.QueryContext(ctx, `SELECT id, sfu_room, egress_id FROM recordings WHERE status='running' AND started_at < ?`, time.Now().Add(-24*time.Hour).Unix()); rerr == nil {
		type staleRow struct {
			id       int64
			sfuRoom  string
			egressID string
		}
		var stale []staleRow
		for rows.Next() {
			var r2 staleRow
			if rows.Scan(&r2.id, &r2.sfuRoom, &r2.egressID) == nil {
				stale = append(stale, r2)
			}
		}
		rows.Close()
		for _, r2 := range stale {
			_ = s.media.StopEgress(ctx, r2.sfuRoom, r2.egressID)
			_, _ = s.st.DB.ExecContext(ctx, `UPDATE recordings SET status='failed', error='stale', ended_at=? WHERE id=? AND status='running'`, time.Now().Unix(), r2.id)
		}
	}
	s.sweepOrphanRecordings(ctx)
}

// sweepOrphanRecordings removes EGRESS_DIR files no row references anymore. LiveKit can
// finalize and write AFTER a delete removed row+file (prod-only races the FakeEgress
// cannot reproduce); the sweep is the backstop. Files younger than an hour are left
// alone so in-flight egress writes are never disturbed.
func (s *Server) sweepOrphanRecordings(ctx context.Context) {
	if s.cfg.EgressDir == "" {
		return
	}
	entries, err := os.ReadDir(s.cfg.EgressDir)
	if err != nil {
		return // missing dir: nothing to sweep
	}
	ref := map[string]bool{}
	rows, err := s.st.DB.QueryContext(ctx, `SELECT DISTINCT file_path FROM recordings WHERE file_path<>''`)
	if err != nil {
		s.log.Error("referenced recordings", "err", err)
		return
	}
	for rows.Next() {
		var p string
		if rows.Scan(&p) == nil {
			ref[filepath.Base(p)] = true
		}
	}
	rows.Close()
	for _, e := range entries {
		if e.IsDir() || ref[e.Name()] {
			continue
		}
		fi, err := e.Info()
		if err != nil || time.Since(fi.ModTime()) < time.Hour {
			continue
		}
		if err := os.Remove(filepath.Join(s.cfg.EgressDir, e.Name())); err != nil {
			s.log.Error("sweep recording file", "file", e.Name(), "err", err)
		}
	}
}

// ---- shared helpers ----

func recordingListJSON(rows []store.Recording, withRoom bool) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, rec := range rows {
		row := map[string]any{
			"id": rec.ID, "status": rec.Status, "startedBy": rec.StartedBy, "startedAt": rec.StartedAt,
			"endedAt": rec.EndedAt, "sizeBytes": rec.SizeBytes,
		}
		if withRoom {
			row["areaId"] = rec.AreaID
		}
		if rec.Status == store.RecFailed {
			row["error"] = rec.Error
		}
		out = append(out, row)
	}
	return out
}

// sanitizeFileToken bounds an area id for use inside a server-built file name (the base
// name is still rebuilt through filepath.Base when read back).
func sanitizeFileToken(s string) string {
	const max = 40
	out := make([]byte, 0, max)
	for i := 0; i < len(s) && len(out) < max; i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_':
			out = append(out, c)
		default:
			out = append(out, '-')
		}
	}
	if len(out) == 0 {
		return "room"
	}
	return string(out)
}
