package world

import (
	"strings"
	"testing"
	"time"
)

func TestBusyExpiryFlipsBackToAvailable(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	b := h.add(2, "member", sx+200, sy)
	h.run(100 * time.Millisecond)
	drain(a)
	h.send(a, ev{kind: evStatus, s: StatusBusy, m: 30})
	h.run(100 * time.Millisecond)
	if got := frames(b); !strings.Contains(got, `"s":"busy"`) {
		t.Fatalf("the roster shows busy: %q", got)
	}
	h.run(31 * time.Minute)
	got := frames(b)
	if !strings.Contains(got, `"s":"available"`) {
		t.Fatalf("the expiry flips the player back to available: %q", got)
	}
	if a.Status != StatusAvailable || !a.statusUntil.IsZero() {
		t.Fatalf("the timer is cleared: status=%q until=%v", a.Status, a.statusUntil)
	}
}

func TestBusyWithInvalidMinutesIsPlainBusy(t *testing.T) {
	h := newHarness(t)
	bad := []int{0, -5, 241, 100000}
	for i, m := range bad {
		a := h.add(uint32(i+1), "member", sx, sy)
		h.send(a, ev{kind: evStatus, s: StatusBusy, m: m})
		h.run(100 * time.Millisecond)
		if a.Status != StatusBusy || !a.statusUntil.IsZero() {
			t.Fatalf("m=%d must be plain busy, got status=%q until=%v", m, a.Status, a.statusUntil)
		}
	}
}

func TestStatusChangeClearsTheExpiryAndHelloCarriesIt(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	h.run(100 * time.Millisecond)
	h.send(a, ev{kind: evStatus, s: StatusBusy, m: 20})
	h.run(100 * time.Millisecond)
	if a.statusUntil.IsZero() {
		t.Fatal("busy with minutes arms the timer")
	}
	h.send(a, ev{kind: evStatus, s: StatusBusy, m: 45}) // a new duration re-arms
	h.run(100 * time.Millisecond)
	if a.statusUntil.Before(h.now.Add(44 * time.Minute)) {
		t.Fatalf("a second duration re-arms the timer: %v", a.statusUntil)
	}
	h.send(a, ev{kind: evStatus, s: StatusAway}) // any different status clears it
	h.run(100 * time.Millisecond)
	if !a.statusUntil.IsZero() {
		t.Fatal("a different status clears the timer")
	}
	// hello carries the remaining whole seconds (self only)
	b := h.add(2, "member", sx+20, sy)
	h.send(b, ev{kind: evStatus, s: StatusBusy, m: 10})
	h.run(100 * time.Millisecond)
	h.w.sendHello(b, h.now)
	if got := frames(b); !strings.Contains(got, `"se":`) {
		t.Fatalf("hello carries the remaining seconds: %q", got)
	}
}
