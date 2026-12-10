package world

import (
	"strings"
	"testing"
)

// Invisibility must not be a delivery oracle or a presence leak: a direct message to
// an invisible player is indistinguishable from one to a missing player (no "t":"d"
// frame reaches either party), and the presence directory never lists invisible
// players nor publishes a raw invisible status.

func TestDirectMessageToInvisibleIsSilent(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	b := h.add(2, "member", 3*16, 3*16)
	h.send(a, ev{kind: evStatus, s: StatusInvisible})
	drain(a) // join/status noise
	drain(b)
	h.w.handle(ev{kind: evChat, p: b, gen: b.gen, s: "d", id: 1, info: UserInfo{Name: "secret"}}, h.now)
	// direct chat is a "c" frame with sc:"d" (protocol.md); assert on that marker
	if got := frames(b); strings.Contains(got, `"sc":"d"`) {
		t.Fatalf("the sender must not learn the invisible player is online: %q", got)
	}
	if got := frames(a); strings.Contains(got, `"sc":"d"`) {
		t.Fatalf("the invisible player must not receive the message: %q", got)
	}
}

func TestPresenceListExcludesInvisible(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	b := h.add(2, "member", 3*16, 3*16)
	h.send(b, ev{kind: evStatus, s: StatusBusy})
	h.send(a, ev{kind: evStatus, s: StatusInvisible})
	ch := make(chan []PresenceEntry, 1)
	h.w.handle(ev{kind: evPresence, pres: ch}, h.now)
	list := <-ch
	found := false
	for _, e := range list {
		if e.ID == a.ID {
			t.Fatalf("invisible players must not appear in the presence list: %+v", list)
		}
		if e.Status == string(StatusInvisible) {
			t.Fatalf("a raw invisible status must never be published: %+v", list)
		}
		if e.ID == b.ID {
			found = true
			if e.Status != string(StatusBusy) {
				t.Fatalf("a visible player's status must be published as-is: %+v", e)
			}
		}
	}
	if !found {
		t.Fatalf("the visible player must still be listed: %+v", list)
	}
}
