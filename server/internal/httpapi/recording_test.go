package httpapi

import (
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"tilework/internal/config"
	"tilework/internal/media"
	"tilework/internal/store"
)

// recordingRig: an org with an org workspace over the default map, fake-SFU media and a
// real EGRESS_DIR, so the FakeEgress lifecycle (start -> stop -> poll -> file) runs.
func recordingRig(t *testing.T) (*rig, *user, string, string) {
	t.Helper()
	// the fake SFU is injected through the constructor: overwriting rig.srv.media after
	// New() races the background reconcile goroutine (found by go test -race)
	r := newRigMedia(t, func(c *config.Config) { c.EgressDir = t.TempDir() }, media.NewFake(slog.New(slog.NewTextHandler(io.Discard, nil))))
	noAuthLimit(r)
	noOrgLimit(r)
	r.srv.recLim = newLimiter(1000, 1000)
	owner := signedIn(t, r, "owner@example.com")
	code, org := postJSON(t, owner, r.ts.URL, "/api/orgs", map[string]any{"name": "Acme"})
	if code != 200 {
		t.Fatalf("org: %d %v", code, org)
	}
	slug := org["slug"].(string)
	orgID := int64(org["id"].(float64))
	if code, _ = postJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/onboarding/complete", map[string]any{}); code != 200 && code != 204 {
		t.Fatalf("onboarding: %d", code)
	}
	code, ws := postJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/workspaces", map[string]any{"name": "HQ", "access": "org"})
	if code != 200 {
		t.Fatalf("workspace: %d %v", code, ws)
	}
	wsSlug := ws["slug"].(string)
	return r, &user{r: r, c: owner, ID: orgOwnerID(t, r, orgID)}, slug, wsSlug
}

func orgOwnerID(t *testing.T, r *rig, orgID int64) int64 {
	t.Helper()
	var id int64
	if err := r.st.DB.QueryRow(`SELECT user_id FROM organization_members WHERE org_id=? AND role='owner'`, orgID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestRecordingAuthzMatrix(t *testing.T) {
	r, owner, slug, ws := recordingRig(t)
	member := orgMemberClient(t, r, orgIDOf(t, r, slug), "member@example.com", "member")
	base := "/api/orgs/" + slug + "/workspaces/" + ws + "/rooms/aurora"

	// plain member: no start, no stop, no org-level delete
	if code, out := postJSON(t, member, r.ts.URL, base+"/recordings", nil); code != http.StatusForbidden {
		t.Fatalf("member start: %d %v", code, out)
	}
	recID, err := r.st.CreateRecording(t.Context(), orgIDOf(t, r, slug), officeIDOf(t, r, slug, ws), "aurora", "o1.r.aurora", "fake-egress-1", owner.ID, time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	if code, _ := postJSON(t, member, r.ts.URL, base+"/recordings/"+strconv.FormatInt(recID, 10)+"/stop", nil); code != http.StatusForbidden {
		t.Fatalf("member stop: %d", code)
	}
	// room listing needs View: the plain member sees an open room
	if code, out := getJSON(t, member, r.ts.URL, base+"/recordings"); code != 200 {
		t.Fatalf("member list: %d %v", code, out)
	} else if len(out["recordings"].([]any)) != 1 {
		t.Fatalf("member list must show the seeded row: %v", out)
	}

	// moderator start with no live meeting (idle world): 409
	if code, out := postJSON(t, owner.c, r.ts.URL, base+"/recordings", nil); code != http.StatusConflict {
		t.Fatalf("owner start without a live meeting: %d %v", code, out)
	}

	// foreign room and foreign recording: indistinguishable from missing
	if code, _ := postJSON(t, owner.c, r.ts.URL, "/api/orgs/"+slug+"/workspaces/"+ws+"/rooms/nosuch/recordings", nil); code != http.StatusNotFound {
		t.Fatalf("unknown room start: %d", code)
	}
}

func orgIDOf(t *testing.T, r *rig, slug string) int64 {
	t.Helper()
	var id int64
	if err := r.st.DB.QueryRow(`SELECT id FROM organizations WHERE slug=?`, slug).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func officeIDOf(t *testing.T, r *rig, slug, ws string) int64 {
	t.Helper()
	var id int64
	if err := r.st.DB.QueryRow(`SELECT o.id FROM offices o JOIN organizations g ON g.id=o.org_id WHERE g.slug=? AND o.ws_slug=?`, slug, ws).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestRecordingPlaybackAndOrgRoutes(t *testing.T) {
	r, owner, slug, ws := recordingRig(t)
	member := orgMemberClient(t, r, orgIDOf(t, r, slug), "member@example.com", "member")
	orgID := orgIDOf(t, r, slug)
	officeID := officeIDOf(t, r, slug, ws)
	base := "/api/orgs/" + slug + "/workspaces/" + ws + "/rooms/aurora"

	// a completed recording with a real file (the FakeEgress writer)
	file := filepath.Join(r.cfg.EgressDir, "rec-test.mp4")
	if err := os.WriteFile(file, media.TinyMP4(), 0o644); err != nil {
		t.Fatal(err)
	}
	recID, err := r.st.CreateRecording(t.Context(), orgID, officeID, "aurora", "o1.r.aurora", "fake-egress-x", owner.ID, time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	if err := r.st.FinishRecording(t.Context(), recID, store.RecCompleted, time.Now().Unix(), "rec-test.mp4", int64(media.TinyMP4Len), ""); err != nil {
		t.Fatal(err)
	}

	// playback by a plain org member: 200, and Range works (http.ServeContent)
	if code, body := getFile(t, member, r.ts.URL, base+"/recordings/"+strconv.FormatInt(recID, 10)+"/media", ""); code != 200 || len(body) != media.TinyMP4Len {
		t.Fatalf("member playback: %d len=%d", code, len(body))
	}
	if code, _ := getFile(t, member, r.ts.URL, base+"/recordings/"+strconv.FormatInt(recID, 10)+"/media", "bytes=0-3"); code != 206 {
		t.Fatalf("range playback: %d", code)
	}
	// a running recording is not playable yet
	runID, _ := r.st.CreateRecording(t.Context(), orgID, officeID, "aurora", "o1.r.aurora", "fake-egress-y", owner.ID, time.Now().Unix())
	if code, _ := getFile(t, member, r.ts.URL, base+"/recordings/"+strconv.FormatInt(runID, 10)+"/media", ""); code != 409 {
		t.Fatalf("running playback: %d", code)
	}

	// org-level list is admin-only; org-level playback stays member-accessible
	// (the archived-room fallback route)
	if code, _ := getJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/recordings"); code != http.StatusForbidden {
		t.Fatalf("member org list must be refused: %d", code)
	}
	if code, out := getJSON(t, owner.c, r.ts.URL, "/api/orgs/"+slug+"/recordings"); code != 200 {
		t.Fatalf("owner org list: %d", code)
	} else if len(out["recordings"].([]any)) != 2 {
		t.Fatalf("org list rows: %v", out)
	}
	if code, _ := getFile(t, member, r.ts.URL, "/api/orgs/"+slug+"/recordings/"+strconv.FormatInt(recID, 10)+"/media", ""); code != 200 {
		t.Fatalf("org-level playback: %d", code)
	}

	// delete is admin-only and removes file + row
	if code, _ := deleteJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/recordings/"+strconv.FormatInt(recID, 10)); code != http.StatusForbidden {
		t.Fatalf("member delete: %d", code)
	}
	if code, _ := deleteJSON(t, owner.c, r.ts.URL, "/api/orgs/"+slug+"/recordings/"+strconv.FormatInt(recID, 10)); code != 200 {
		t.Fatalf("owner delete: %d", code)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("delete must remove the file")
	}
	if _, err := r.st.RecordingByID(t.Context(), recID); err != store.ErrNotFound {
		t.Fatalf("delete must remove the row, got err=%v", err)
	}
}

// The full FakeEgress lifecycle through the poll: start -> stop -> one poll finalizes the
// row with the file path and size and clears the world-side state.
func TestRecordingPollFinalizesStoppedRecording(t *testing.T) {
	r, owner, slug, ws := recordingRig(t)
	orgID := orgIDOf(t, r, slug)
	officeID := officeIDOf(t, r, slug, ws)
	ectx := t.Context()

	room := "o" + strconv.FormatInt(officeID, 10) + ".r.aurora"
	file := filepath.Join(r.cfg.EgressDir, "rec-poll.mp4")
	id, err := r.srv.media.StartEgress(ectx, room, file)
	if err != nil {
		t.Fatal(err)
	}
	recID, err := r.st.CreateRecording(ectx, orgID, officeID, "aurora", room, id, owner.ID, time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	r.srv.pollEgressOnce(ectx)
	rec, _ := r.st.RecordingByID(ectx, recID)
	if rec.Status != store.RecRunning {
		t.Fatalf("an active egress must stay running, got %s", rec.Status)
	}
	if err := r.srv.media.StopEgress(ectx, "aurora", id); err != nil {
		t.Fatal(err)
	}
	r.srv.pollEgressOnce(ectx)
	rec, err = r.st.RecordingByID(ectx, recID)
	if err != nil {
		t.Fatal(err)
	}
	if rec.Status != store.RecCompleted {
		t.Fatalf("a stopped egress must finalize as completed, got %s (%s)", rec.Status, rec.Error)
	}
	if rec.FilePath != "rec-poll.mp4" || rec.SizeBytes != int64(media.TinyMP4Len) {
		t.Fatalf("finalized row must carry the file name and size: %q %d", rec.FilePath, rec.SizeBytes)
	}
	// an unknown egress id fails the row on the next poll
	badID, err := r.st.CreateRecording(ectx, orgID, officeID, "horizon", room, "fake-egress-gone", owner.ID, time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	r.srv.pollEgressOnce(ectx)
	rec, _ = r.st.RecordingByID(ectx, badID)
	if rec.Status != store.RecFailed {
		t.Fatalf("an unknown egress must fail the row, got %s", rec.Status)
	}
}

// Retention: finalized recordings older than the cutoff lose file and row.
func TestRecordingRetentionJanitor(t *testing.T) {
	r, _, slug, ws := recordingRig(t)
	orgID := orgIDOf(t, r, slug)
	officeID := officeIDOf(t, r, slug, ws)
	old := time.Now().AddDate(0, 0, -(r.cfg.RecordingRetentionDays + 5)).Unix()
	file := filepath.Join(r.cfg.EgressDir, "rec-old.mp4")
	os.WriteFile(file, media.TinyMP4(), 0o644)
	id, _ := r.st.CreateRecording(t.Context(), orgID, officeID, "aurora", "o.r.aurora", "fake-egress-old", 1, old)
	if err := r.st.FinishRecording(t.Context(), id, store.RecCompleted, old, "rec-old.mp4", 8, ""); err != nil {
		t.Fatal(err)
	}
	fresh, _ := r.st.CreateRecording(t.Context(), orgID, officeID, "aurora", "o.r.aurora", "fake-egress-new", 1, time.Now().Unix())
	r.srv.janitorOnce(t.Context())
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("the janitor must delete expired recording files")
	}
	if _, err := r.st.RecordingByID(t.Context(), id); err != store.ErrNotFound {
		t.Fatal("the janitor must delete expired recording rows")
	}
	if _, err := r.st.RecordingByID(t.Context(), fresh); err != nil {
		t.Fatalf("recent rows must survive: %v", err)
	}
}

// ---- tiny HTTP helpers (binary bodies do not fit do()'s JSON decoding) ----

func getFile(t *testing.T, c *http.Client, base, path, rangeHeader string) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, base+path, nil)
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

// F5: the one-running-per-area guard lives in the database, not in a check-then-act
// handler; a concurrent start loses with a distinct error.
func TestRecordingOneRunningPerArea(t *testing.T) {
	r, owner, slug, ws := recordingRig(t)
	orgID := orgIDOf(t, r, slug)
	officeID := officeIDOf(t, r, slug, ws)
	ectx := t.Context()
	if _, err := r.st.CreateRecording(ectx, orgID, officeID, "aurora", "o.r.aurora", "fake-egress-a", owner.ID, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	if _, err := r.st.CreateRecording(ectx, orgID, officeID, "aurora", "o.r.aurora", "fake-egress-b", owner.ID, time.Now().Unix()); err != store.ErrRecRunning {
		t.Fatalf("second running row must fail with ErrRecRunning, got %v", err)
	}
	if _, err := r.st.CreateRecording(ectx, orgID, officeID, "horizon", "o.r.horizon", "fake-egress-c", owner.ID, time.Now().Unix()); err != nil {
		t.Fatalf("another area may record concurrently: %v", err)
	}
}

// F12: a restricted room's audio stays restricted on both route shapes.
func TestRestrictedRoomPlayback(t *testing.T) {
	r, owner, slug, ws := recordingRig(t)
	orgID := orgIDOf(t, r, slug)
	officeID := officeIDOf(t, r, slug, ws)
	member := orgMemberClient(t, r, orgID, "member@example.com", "member")
	file := filepath.Join(r.cfg.EgressDir, "rec-board.mp4")
	if err := os.WriteFile(file, media.TinyMP4(), 0o644); err != nil {
		t.Fatal(err)
	}
	// boardroom is admins-only on the default map
	recID, err := r.st.CreateRecording(t.Context(), orgID, officeID, "boardroom", "o1.r.boardroom", "fake-egress-bd", owner.ID, time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	if err := r.st.FinishRecording(t.Context(), recID, store.RecCompleted, time.Now().Unix(), "rec-board.mp4", int64(media.TinyMP4Len), ""); err != nil {
		t.Fatal(err)
	}
	roomBase := "/api/orgs/" + slug + "/workspaces/" + ws + "/rooms/boardroom"
	// non-viewer on the room route: 403
	if code, _ := getFile(t, member, r.ts.URL, roomBase+"/recordings/"+strconv.FormatInt(recID, 10)+"/media", ""); code != http.StatusForbidden {
		t.Fatalf("member playback of a restricted room (room route): %d", code)
	}
	// the org route must not become the bypass: member 403, owner 200
	if code, _ := getFile(t, member, r.ts.URL, "/api/orgs/"+slug+"/recordings/"+strconv.FormatInt(recID, 10)+"/media", ""); code != http.StatusForbidden {
		t.Fatalf("member playback of a restricted room (org route): %d", code)
	}
	if code, _ := getFile(t, owner.c, r.ts.URL, "/api/orgs/"+slug+"/recordings/"+strconv.FormatInt(recID, 10)+"/media", ""); code != http.StatusOK {
		t.Fatalf("owner playback of a restricted room (org route): %d", code)
	}
	// the org list is admin-only
	if code, _ := getJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/recordings"); code != http.StatusForbidden {
		t.Fatalf("member org list: %d", code)
	}
	if code, out := getJSON(t, owner.c, r.ts.URL, "/api/orgs/"+slug+"/recordings"); code != http.StatusOK || len(out["recordings"].([]any)) != 1 {
		t.Fatalf("owner org list: %d %v", code, out)
	}
}

func TestRoomTranscriptsEndpoint(t *testing.T) {
	r, owner, slug, ws := recordingRig(t)
	orgID := orgIDOf(t, r, slug)
	officeID := officeIDOf(t, r, slug, ws)
	member := orgMemberClient(t, r, orgID, "member@example.com", "member")

	// Seed transcripts in aurora
	if err := r.st.SaveTranscript(t.Context(), orgID, officeID, "aurora", owner.ID, "hello world", time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}

	// aurora is open to all: member can read transcripts
	auroraBase := "/api/orgs/" + slug + "/workspaces/" + ws + "/rooms/aurora/transcripts"
	if code, out := getJSON(t, member, r.ts.URL, auroraBase); code != http.StatusOK {
		t.Fatalf("member reading open room transcripts: %d %v", code, out)
	} else {
		lines, ok := out["lines"].([]any)
		if !ok || len(lines) != 1 {
			t.Fatalf("expected 1 line in aurora transcripts, got %v", out)
		}
	}

	// boardroom is restricted: member has no View permission, gets 404
	boardBase := "/api/orgs/" + slug + "/workspaces/" + ws + "/rooms/boardroom/transcripts"
	if code, _ := getJSON(t, member, r.ts.URL, boardBase); code != http.StatusNotFound {
		t.Fatalf("member reading restricted room transcripts must get 404, got %d", code)
	}

	// owner has View permission in boardroom: gets 200
	if code, out := getJSON(t, owner.c, r.ts.URL, boardBase); code != http.StatusOK {
		t.Fatalf("owner reading boardroom transcripts: %d %v", code, out)
	} else if lines, ok := out["lines"].([]any); !ok || len(lines) != 0 {
		t.Fatalf("expected empty lines in boardroom, got %v", out)
	}
}
