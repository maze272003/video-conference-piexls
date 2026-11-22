package world

import (
	"strings"
	"testing"
	"time"

	"tilework/internal/gamemap"
)

// drainRecs consumes a player's outbound frames and returns the {t:"rec"} payloads.
func drainRecs(p *Player) []string {
	var out []string
	for {
		select {
		case b := <-p.out:
			if strings.HasPrefix(string(b), `{"t":"rec"`) {
				out = append(out, string(b))
			}
		default:
			return out
		}
	}
}

// The world's recording entry points, driven synchronously like every other test here.
func (h *harness) recStart(st RecState) bool {
	reply := make(chan bool, 1)
	h.w.handle(ev{kind: evRecStart, rec: st, brec: reply}, h.now)
	return <-reply
}

func (h *harness) recStop(areaID, reason string) {
	h.w.handle(ev{kind: evRecStop, s: areaID, x: recReasonCode(reason)}, h.now)
}

func (h *harness) recStopIf(areaID string, id int64, reason string) {
	h.w.handle(ev{kind: evRecStop, s: areaID, x: recReasonCode(reason), rid: id}, h.now)
}

// A recording can only start on a live room group (409 at the HTTP layer otherwise).
func TestRecordingStartNeedsLiveRoomGroup(t *testing.T) {
	h := newHarness(t)
	if h.recStart(RecState{ID: 1, AreaID: "horizon", By: 7, Name: "Ana", Since: h.now}) {
		t.Fatal("recording must not start without a live room group")
	}
}

// The start broadcast reaches only the room group's members; joiners see the state in
// the conv join payload; stop broadcasts an off frame.
func TestRecordingBroadcastAndJoinPayload(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", 46*16+8, 5*16+8) // Aurora
	b := h.add(2, "member", 56*16+8, 5*16+8)
	out := h.add(3, "member", 20*16, 28*16) // social area, not in the room
	for _, p := range []*Player{a, b, out} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	drain(a)
	drain(b)
	drain(out)
	st := RecState{ID: 42, AreaID: "aurora", By: a.ID, Name: "Ana", Since: h.now}
	if !h.recStart(st) {
		t.Fatal("recording must start on a live room group")
	}
	gotA := drainRecs(a)
	gotB := drainRecs(b)
	if len(gotA) != 1 || !strings.Contains(gotA[0], `"on":true`) || !strings.Contains(gotA[0], `"id":42`) || !strings.Contains(gotA[0], `"n":"Ana"`) {
		t.Fatalf("member a missed the rec-on frame: %v", gotA)
	}
	if len(gotB) != 1 {
		t.Fatalf("member b missed the rec-on frame: %v", gotB)
	}
	if len(drainRecs(out)) != 0 {
		t.Fatal("the rec frame must not reach players outside the room group")
	}
	// a joiner mid-recording sees the state in its conv join payload
	c := h.add(4, "member", 47*16+8, 5*16+8)
	h.consent(c, true)
	h.run(2 * time.Second)
	joined := false
	for {
		select {
		case m := <-c.out:
			if strings.Contains(string(m), `"rec":{"on":true,"id":42`) {
				joined = true
			}
		default:
			if !joined {
				t.Fatal("the conv join payload must carry the recording state")
			}
			h.recStop("aurora", RecReasonStop)
			offs := drainRecs(a)
			if len(offs) != 1 || !strings.Contains(offs[0], `"on":false`) || strings.Contains(offs[0], `"reason"`) {
				t.Fatalf("expected a plain rec-off frame, got %v", offs)
			}
			return
		}
	}
}

// N1 (plan §2.1): a map reload that keeps the area and its access keeps the recording;
// a changed access rule ends it with an explicit rec-off and the end hook.
func TestRecordingSurvivesMapReloadButNotAccessChange(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", 46*16+8, 5*16+8)
	b := h.add(2, "member", 56*16+8, 5*16+8)
	for _, p := range []*Player{a, b} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	drain(a)
	drain(b)
	ended := ""
	h.w.OnRecordingEnd = func(officeID int64, areaID string, recID int64, reason string) { ended = areaID + "/" + reason }
	st := RecState{ID: 7, AreaID: "aurora", By: a.ID, Name: "Ana", Since: h.now}
	if !h.recStart(st) {
		t.Fatal("setup: recording must start")
	}
	drainRecs(a)

	// 1. same areas (only an unrelated wall changes): the recording survives
	m := gamemap.Default()
	row := []byte(m.Walls[28])
	row[20] = '#'
	m.Walls[28] = string(row)
	cm, err := gamemap.Compile(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.w.doReloadMap(cm, h.now); err != nil {
		t.Fatal(err)
	}
	if _, still := h.w.rec["aurora"]; !still {
		t.Fatal("a map reload that keeps the area and its access must keep the recording")
	}
	if len(drainRecs(a)) != 0 {
		t.Fatal("no rec-off may be broadcast when the recording survives")
	}
	if a.group == nil || b.group == nil || a.group != b.group {
		t.Fatal("the room group must survive a reload that keeps the area")
	}

	// 2. the area's access changes: the recording ends with an explicit rec-off
	m2 := gamemap.Default()
	for i := range m2.Areas {
		if m2.Areas[i].ID == "aurora" {
			m2.Areas[i].Access.Mode = gamemap.AccessAdmins
		}
	}
	cm2, err := gamemap.Compile(m2)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.w.doReloadMap(cm2, h.now); err != nil {
		t.Fatal(err)
	}
	if _, still := h.w.rec["aurora"]; still {
		t.Fatal("a changed access rule must end the recording")
	}
	offs := drainRecs(a)
	if len(offs) != 1 || !strings.Contains(offs[0], `"reason":"area"`) {
		t.Fatalf("expected an explicit rec-off with reason area, got %v", offs)
	}
	if ended != "aurora/area" {
		t.Fatalf("the end hook must fire with the area and reason, got %q", ended)
	}
}

// Restart re-adoption (N2): seeded state reaches joiners through the conv payload.
func TestSeedRecordingsReachJoiners(t *testing.T) {
	h := newHarness(t)
	h.w.SeedRecordings([]RecState{{ID: 9, AreaID: "horizon", By: 3, Name: "Bo", Since: h.now}})
	a := h.add(1, "member", 50*16+8, 20*16+8) // Horizon
	h.consent(a, true)
	h.run(2 * time.Second)
	for {
		select {
		case m := <-a.out:
			if strings.Contains(string(m), `"rec":{"on":true,"id":9`) {
				return
			}
		default:
			t.Fatal("a joiner after a restart must see the seeded recording state")
		}
	}
}

// RecordingStopIf clears only the recording it names: a delayed end for an old row
// must never silence a newer recording in the same area.
func TestRecordingStopIfTargetsOnlyThatRecording(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", 46*16+8, 5*16+8)
	b := h.add(2, "member", 56*16+8, 5*16+8)
	for _, p := range []*Player{a, b} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	drain(a)
	drain(b)
	st := RecState{ID: 11, AreaID: "aurora", By: a.ID, Name: "Ana", Since: h.now}
	if !h.recStart(st) {
		t.Fatal("setup: recording must start")
	}
	drainRecs(a)                             // the rec-on broadcast
	h.recStopIf("aurora", 999, RecReasonEnd) // wrong id: nothing happens
	if _, on := h.w.rec["aurora"]; !on {
		t.Fatal("a stop-if for another recording id must not clear the state")
	}
	if len(drainRecs(a)) != 0 {
		t.Fatal("no rec-off may be broadcast for a wrong id")
	}
	h.recStopIf("aurora", 11, RecReasonEnd) // the right id ends it
	if _, on := h.w.rec["aurora"]; on {
		t.Fatal("the matching id must clear the state")
	}
	offs := drainRecs(a)
	if len(offs) != 1 || !strings.Contains(offs[0], `"reason":"end"`) {
		t.Fatalf("expected rec-off with reason end, got %v", offs)
	}
}
