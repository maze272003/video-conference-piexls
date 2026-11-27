package store

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestTranscriptsStore(t *testing.T) {
	s, o := open(t)
	ctx := context.Background()

	u1, _, err := s.AddMember(ctx, o.ID, "Alice", json.RawMessage("{}"), "")
	if err != nil {
		t.Fatal(err)
	}
	u2, _, err := s.AddMember(ctx, o.ID, "Bob", json.RawMessage("{}"), "")
	if err != nil {
		t.Fatal(err)
	}

	orgID := o.OrgID
	areaA := "aurora"
	areaB := "horizon"

	now := time.Now().UnixMilli()
	if err := s.SaveTranscript(ctx, orgID, o.ID, areaA, u1, "hello from alice", now-2000); err != nil {
		t.Fatalf("save transcript: %v", err)
	}
	if err := s.SaveTranscript(ctx, orgID, o.ID, areaA, u2, "hi alice", now-1000); err != nil {
		t.Fatalf("save transcript: %v", err)
	}
	if err := s.SaveTranscript(ctx, orgID, o.ID, areaB, u1, "separate room message", now); err != nil {
		t.Fatalf("save transcript: %v", err)
	}

	linesA, err := s.RoomTranscripts(ctx, o.ID, areaA, 50)
	if err != nil {
		t.Fatalf("room transcripts: %v", err)
	}
	if len(linesA) != 2 {
		t.Fatalf("expected 2 lines in areaA, got %d", len(linesA))
	}
	// Chronological order: oldest first
	if linesA[0].Name != "Alice" || linesA[0].Text != "hello from alice" {
		t.Fatalf("unexpected line 0: %+v", linesA[0])
	}
	if linesA[1].Name != "Bob" || linesA[1].Text != "hi alice" {
		t.Fatalf("unexpected line 1: %+v", linesA[1])
	}

	// Area isolation
	linesB, err := s.RoomTranscripts(ctx, o.ID, areaB, 50)
	if err != nil {
		t.Fatalf("room transcripts B: %v", err)
	}
	if len(linesB) != 1 || linesB[0].Text != "separate room message" {
		t.Fatalf("unexpected lines in areaB: %+v", linesB)
	}

	// Purge older than now - 1500 removes the first line
	if err := s.PurgeTranscripts(ctx, now-1500); err != nil {
		t.Fatalf("purge transcripts: %v", err)
	}
	linesA2, err := s.RoomTranscripts(ctx, o.ID, areaA, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(linesA2) != 1 || linesA2[0].Text != "hi alice" {
		t.Fatalf("expected 1 line remaining after purge, got: %+v", linesA2)
	}
}
