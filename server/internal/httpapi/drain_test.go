package httpapi

import (
	"context"
	"testing"
	"time"
)

// Shutdown drain: rows already queued when the server context dies must still persist —
// the drain writes them under a fresh bounded context, not the dead server one.
func TestDrainQueuesPersistsQueuedRows(t *testing.T) {
	r := newRig(t, nil)
	office, err := r.st.OfficeBySlug(context.Background(), "default")
	if err != nil {
		t.Fatal(err)
	}
	admin, code := r.join("Ana", "")
	if code != 200 {
		t.Fatalf("join: %d", code)
	}
	// a minimal worker sharing the rig's store; recEndQ stays nil (never selected)
	s := &Server{st: r.srv.st, log: r.srv.log,
		boardQ: make(chan boardSave, 8), auditQ: make(chan actionSave, 8),
		chatQ: make(chan chatSave, 8), posQ: make(chan posSave, 8)}
	s.chatQ <- chatSave{office: office.ID, user: admin.ID, text: "x", ts: 1}
	s.auditQ <- actionSave{office: office.ID, actor: admin.ID, action: "test.drill"}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan struct{})
	go func() { s.savePositions(ctx); close(done) }()
	<-done

	// both rows must be readable from the store within a short poll
	var chatLen, auditLen int
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && (chatLen < 1 || auditLen < 1) {
		if rows, err := r.st.RecentChat(context.Background(), office.ID, 10); err == nil {
			chatLen = len(rows)
		}
		if entries, err := r.st.ListAudit(context.Background(), office.ID, 100); err == nil {
			auditLen = len(entries)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if chatLen != 1 || auditLen != 1 {
		t.Fatalf("queued rows must persist after ctx cancel: chat=%d audit=%d", chatLen, auditLen)
	}
}
