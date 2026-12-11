package world

import (
	"strings"
	"testing"
	"time"
)

// The starter map's rooms: Aurora sits at tiles 46-56 x 5, the social area at 20 x 28
// (the same fixtures recording_test.go uses).
func TestRoomCallCountsArePublished(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", 46*16+8, 5*16+8) // Aurora
	b := h.add(2, "member", 56*16+8, 5*16+8)
	out := h.add(3, "member", 20*16, 28*16) // social area, not in the room
	for _, p := range []*Player{a, b} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	aurora, social := -1, -1
	for i, ar := range h.w.m.Map.Areas {
		switch ar.ID {
		case "aurora":
			aurora = i
		case "social":
			social = i
		}
	}
	if aurora < 0 || social < 0 {
		t.Fatalf("the starter map has aurora and social: %d %d", aurora, social)
	}
	h.run(2500 * time.Millisecond)
	got := frames(out)
	if !strings.Contains(got, `"cc":[`) {
		t.Fatalf("ac carries cc: %q", got)
	}
	if h.w.lastCallCounts[aurora] != 2 {
		t.Fatalf("two members of the aurora call, got %v", h.w.lastCallCounts)
	}
	if h.w.lastCallCounts[social] != 0 {
		t.Fatalf("an outsider's area has no call count: %v", h.w.lastCallCounts)
	}
	// busy leaves the group: the next changed counts pass drops her
	h.send(b, ev{kind: evStatus, s: StatusBusy})
	h.run(2500 * time.Millisecond)
	if h.w.lastCallCounts[aurora] != 1 {
		t.Fatalf("leaving the call updates cc: %v", h.w.lastCallCounts)
	}
}

func TestOpenFloorCallsAreNotAttributed(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", 20*16, 28*16)      // social, adjacent
	b := h.add(2, "member", 20*16+10, 28*16+5) // social, within join radius
	for _, p := range []*Player{a, b} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	social := -1
	for i, ar := range h.w.m.Map.Areas {
		if ar.ID == "social" {
			social = i
		}
	}
	open := false
	for _, g := range h.w.groups {
		if !g.isRoom && len(g.members) >= 2 {
			open = true
		}
	}
	if !open {
		t.Fatal("precondition: an open-floor group formed")
	}
	h.run(2500 * time.Millisecond)
	if h.w.lastCallCounts[social] != 0 {
		t.Fatalf("open-floor calls are not attributed to any area: %v", h.w.lastCallCounts)
	}
}
