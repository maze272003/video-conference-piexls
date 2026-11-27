package world

import (
	"strings"
	"testing"
	"time"
)

func TestTranscriptBroadcastAndHook(t *testing.T) {
	h := newHarness(t)
	var gotOffice int64
	var gotArea string
	var gotFrom uint32
	var gotName string
	var gotText string
	var gotTS int64

	h.w.OnTranscript = func(officeID int64, areaID string, from uint32, name, text string, tsMillis int64) {
		gotOffice = officeID
		gotArea = areaID
		gotFrom = from
		gotName = name
		gotText = text
		gotTS = tsMillis
	}

	a := h.add(1, "member", 46*16+8, 5*16+8) // Aurora room
	a.Name = "Alice"
	b := h.add(2, "member", 56*16+8, 5*16+8) // Aurora room
	b.Name = "Bob"
	out := h.add(3, "member", 20*16, 28*16)  // outside Aurora
	for _, p := range []*Player{a, b, out} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	drain(a)
	drain(b)
	drain(out)

	// Alice sends a transcript line
	h.w.handle(ev{kind: evTranscript, p: a, gen: a.gen, s: "testing 1 2 3"}, h.now)

	// Outbound frame on a and b: {"t":"tr","u":1,"n":"Alice","x":"testing 1 2 3"}
	var aSaw, bSaw, outSaw bool
	for {
		select {
		case msg := <-a.out:
			if strings.Contains(string(msg), `{"t":"tr","u":1,"n":"Alice","x":"testing 1 2 3"}`) {
				aSaw = true
			}
		default:
			goto checkB
		}
	}
checkB:
	for {
		select {
		case msg := <-b.out:
			if strings.Contains(string(msg), `{"t":"tr","u":1,"n":"Alice","x":"testing 1 2 3"}`) {
				bSaw = true
			}
		default:
			goto checkOut
		}
	}
checkOut:
	for {
		select {
		case msg := <-out.out:
			if strings.Contains(string(msg), `"t":"tr"`) {
				outSaw = true
			}
		default:
			goto done
		}
	}
done:
	if !aSaw || !bSaw {
		t.Fatalf("expected both Alice and Bob to receive transcript: a=%v b=%v", aSaw, bSaw)
	}
	if outSaw {
		t.Fatal("Eve outside the room must NOT receive the transcript")
	}

	// Verify hook invocation
	if gotOffice != h.w.OfficeID || gotArea != "aurora" || gotFrom != a.ID || gotName != "Alice" || gotText != "testing 1 2 3" || gotTS == 0 {
		t.Fatalf("unexpected hook values: office=%d area=%s from=%d name=%s text=%s ts=%d", gotOffice, gotArea, gotFrom, gotName, gotText, gotTS)
	}
}

func TestTranscriptOutsideRoomIgnored(t *testing.T) {
	h := newHarness(t)
	hookCalled := false
	h.w.OnTranscript = func(officeID int64, areaID string, from uint32, name, text string, tsMillis int64) {
		hookCalled = true
	}
	out := h.add(3, "member", 20*16, 28*16) // outside any room
	h.consent(out, true)
	h.run(1 * time.Second)
	drain(out)

	h.w.handle(ev{kind: evTranscript, p: out, gen: out.gen, s: "should be ignored"}, h.now)
	if hookCalled {
		t.Fatal("transcript outside of a room group must not trigger OnTranscript")
	}
}
