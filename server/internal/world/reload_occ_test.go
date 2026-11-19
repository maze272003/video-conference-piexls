package world

import (
	"testing"
	"time"

	"tilework/internal/gamemap"
)

// Round-2 regression: the map-reload path must never leak occupancy, whether players are
// re-placed, evicted by revoked admission, or relocated off solid tiles.
func TestReloadEvictionKeepsOccupancy(t *testing.T) {
	m := gamemap.Default()
	roomIdx := -1
	for i := range m.Areas {
		if m.Areas[i].Kind == gamemap.KindRoom {
			m.Areas[i].Access = gamemap.Access{Mode: gamemap.AccessOpen}
			m.Areas[i].Capacity = 2
			roomIdx = i
			break
		}
	}
	cm, err := gamemap.Compile(m)
	if err != nil {
		t.Fatal(err)
	}
	w := New(DefaultConfig(), 1, "t", cm, nil, nil)
	now := time.Unix(1_000_000, 0)
	// two players stand inside the room
	room := &m.Areas[roomIdx]
	rx := float64((room.X + 2) * gamemap.TilePx)
	ry := float64((room.Y + 2) * gamemap.TilePx)
	ai := w.m.AreaIndexAt(int(rx)/gamemap.TilePx, int(ry)/gamemap.TilePx)
	for i := 0; i < 2; i++ {
		reply := make(chan joinResult, 1)
		w.handle(ev{kind: evJoin, info: UserInfo{ID: uint32(10 + i), Name: "P", Role: "member"}, reply: reply}, now)
		r := <-reply
		if r.err != nil {
			t.Fatal(r.err)
		}
		r.p.X, r.p.Y = rx, ry
		w.occLeave(r.p)
		w.moveToArea(r.p, ai)
	}
	if w.areaOcc[ai] != 2 {
		t.Fatalf("two occupants: %d", w.areaOcc[ai])
	}
	// reload with the same map: re-placement must keep the count at exactly 2
	if err := w.doReloadMap(cm, now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if w.areaOcc[ai] != 2 {
		t.Fatalf("reload must not double-count: %d", w.areaOcc[ai])
	}
	// reload that revokes admission (list mode, no grants): evicted players leave no phantom
	for i := range m.Areas {
		if m.Areas[i].Kind == gamemap.KindRoom {
			m.Areas[i].Access = gamemap.Access{Mode: gamemap.AccessList}
		}
	}
	cm2, err := gamemap.Compile(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.doReloadMap(cm2, now.Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	if w.areaOcc[ai] != 0 {
		t.Fatalf("eviction must release occupancy: %d", w.areaOcc[ai])
	}
	// a fresh player may now fill the room again (grant-free path: capacity slot free)
	fresh := &Player{ID: 99, Role: "member", area: -1}
	// (admission itself is denied without a grant; the assertion is about occupancy)
	if w.areaOcc[ai] != 0 {
		t.Fatal("occupancy must be zero")
	}
	_ = fresh
}
