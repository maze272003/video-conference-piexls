package world

import (
	"context"
	"encoding/json"
	"strconv"
	"time"

	"tilework/internal/gamemap"
)

// Meeting-recording awareness (roadmap §2.1). The server (httpapi) owns the recording
// rows and the egress lifecycle; the world owns the in-memory "this room area is being
// recorded" state, the consent frames to the room group's members, and the N1
// map-reload semantics: room groups survive a reload when their area survives with
// unchanged access; a changed or removed area ends the group AND the recording.

// RecState is one active recording of a room area.
type RecState struct {
	ID     int64 // recordings row id (the client's per-recording dismiss key)
	AreaID string
	By     uint32 // who started it
	Name   string // display name of who started it
	Since  time.Time
}

// Reasons a recording ends, sent as the "reason" field of the rec-off frame.
const (
	RecReasonStop = "stop" // a moderator stopped it
	RecReasonArea = "area" // the area or its access changed (map reload)
	RecReasonEnd  = "end"  // the egress finished or failed on its own
)

// areaIndexByID returns the index of the area with the given ID, or -1.
func (w *World) areaIndexByID(id string) int {
	for i := range w.m.Map.Areas {
		if w.m.Map.Areas[i].ID == id {
			return i
		}
	}
	return -1
}

// RecordingStart marks an area as recorded and tells its room group. It reports false
// when there is no live room group for the area (409 at the HTTP layer).
func (w *World) RecordingStart(ctx context.Context, st RecState) bool {
	reply := make(chan bool, 1)
	if !w.post(ctx, ev{kind: evRecStart, rec: st, brec: reply}) {
		return false
	}
	select {
	case ok := <-reply:
		return ok
	case <-ctx.Done():
		return false
	}
}

// RecordingStop clears the recorded state and tells the room group (any recording).
func (w *World) RecordingStop(ctx context.Context, areaID, reason string) {
	w.post(ctx, ev{kind: evRecStop, s: areaID, x: recReasonCode(reason)})
}

// RecordingStopIf clears the state only when it still belongs to recording id: a poll or
// a delayed end must never kill a newer recording that started in the same area.
func (w *World) RecordingStopIf(ctx context.Context, areaID string, id int64, reason string) {
	w.post(ctx, ev{kind: evRecStop, s: areaID, x: recReasonCode(reason), rid: id})
}

// Recordings snapshots the active recordings (area ID -> row id). The egress poll uses
// it to notice running rows the world no longer knows (a dropped end event).
func (w *World) Recordings(ctx context.Context) (map[string]int64, error) {
	ch := make(chan map[string]int64, 1)
	if !w.post(ctx, ev{kind: evRecSnap, snapRec: ch}) {
		return nil, ctx.Err()
	}
	select {
	case m := <-ch:
		return m, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// SeedRecordings restores recorded-area state after a restart (call before Run, like
// SeedChat): a joiner mid-recording still gets the banner.
func (w *World) SeedRecordings(states []RecState) {
	for _, st := range states {
		w.rec[st.AreaID] = st
	}
}

func recReasonCode(reason string) int {
	switch reason {
	case RecReasonArea:
		return 1
	case RecReasonEnd:
		return 2
	default:
		return 0
	}
}

func recReasonString(code int) string {
	switch code {
	case 1:
		return RecReasonArea
	case 2:
		return RecReasonEnd
	default:
		return RecReasonStop
	}
}

func jsonString(s string) []byte {
	b, _ := json.Marshal(s)
	return b
}

// recFrame builds a {t:"rec"} frame. On-frames carry who started it and when; off-frames
// carry why they ended ("stop" is implied and omitted).
func recFrame(st RecState, on bool, reason string) []byte {
	b := []byte(`{"t":"rec","on":`)
	b = strconv.AppendBool(b, on)
	b = append(b, `,"id":`...)
	b = strconv.AppendInt(b, st.ID, 10)
	b = append(b, `,"by":`...)
	b = strconv.AppendUint(b, uint64(st.By), 10)
	if on {
		b = append(b, `,"n":`...)
		b = append(b, jsonString(st.Name)...)
		b = append(b, `,"ts":`...)
		b = strconv.AppendInt(b, st.Since.UnixMilli(), 10)
	} else if reason != "" && reason != RecReasonStop {
		b = append(b, `,"reason":`...)
		b = append(b, jsonString(reason)...)
	}
	return append(b, '}')
}

// recPayload is the join-time state appended to a room group's conv join.
func (w *World) recPayload(areaID string) []byte {
	st, ok := w.rec[areaID]
	if !ok {
		return nil
	}
	b := []byte(`,"rec":{"on":true,"id":`)
	b = strconv.AppendInt(b, st.ID, 10)
	b = append(b, `,"by":`...)
	b = strconv.AppendUint(b, uint64(st.By), 10)
	b = append(b, `,"n":`...)
	b = append(b, jsonString(st.Name)...)
	b = append(b, `,"ts":`...)
	b = strconv.AppendInt(b, st.Since.UnixMilli(), 10)
	return append(b, '}')
}

// broadcastRec sends the frame to every member of the area's room group (reliable:
// consent awareness must not be dropped for a slow client).
func (w *World) broadcastRec(areaID string, st RecState, on bool, reason string) {
	ai := w.areaIndexByID(areaID)
	if ai < 0 {
		return
	}
	g := w.roomGrp[ai]
	if g == nil {
		return
	}
	f := recFrame(st, on, reason)
	for _, m := range g.members {
		w.sendShared(m, f)
	}
}

// endRecording clears the state, notifies the group and calls the end hook (which must
// not block: it queues the persistence side). id > 0 clears only that recording's state.
func (w *World) endRecording(areaID, reason string, id int64) {
	st, ok := w.rec[areaID]
	if !ok || (id > 0 && st.ID != id) {
		return
	}
	delete(w.rec, areaID)
	w.broadcastRec(areaID, st, false, reason)
	if w.OnRecordingEnd != nil {
		w.OnRecordingEnd(w.OfficeID, areaID, st.ID, reason)
	}
}

// remapRoomGroups is the N1 half of doReloadMap: room groups whose area survives with
// unchanged access keep their members (remapped to the new index); the others are
// dissolved and, when recorded, ended with an explicit rec-off first.
func (w *World) remapRoomGroups(cm *gamemap.Compiled) {
	survivors := make(map[int]*group, len(w.roomGrp))
	for ai, g := range w.roomGrp {
		a := w.m.Map.Areas[ai]
		ni := -1
		var na *gamemap.Area
		for j := range cm.Map.Areas {
			if cm.Map.Areas[j].ID == a.ID {
				ni, na = j, &cm.Map.Areas[j]
				break
			}
		}
		if ni >= 0 && na.Kind == a.Kind && na.Access.Mode == a.Access.Mode && usersEqual(na.Access.Users, a.Access.Users) {
			g.area = ni
			survivors[ni] = g
			continue
		}
		w.endRecording(a.ID, RecReasonArea, 0)
		for len(g.members) > 0 {
			w.leaveGroup(g.members[0])
		}
	}
	w.roomGrp = survivors
}

func usersEqual(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
