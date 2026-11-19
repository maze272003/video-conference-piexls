package world

import (
	"testing"
	"time"

	"tilework/internal/gamemap"
)

// A permission change that revokes a player's area must relocate them on reload, even
// though the tile itself is standable. Players whose grants remain keep their position,
// and door locks (transient admission) never evict — allowedIn ignores them by design.
func TestReloadEvictsRevokedArea(t *testing.T) {
	m := gamemap.Default()
	roomIdx := -1
	for i := range m.Areas {
		if m.Areas[i].Kind == gamemap.KindRoom {
			m.Areas[i].Access = gamemap.Access{Mode: gamemap.AccessList}
			roomIdx = i
			break
		}
	}
	if roomIdx < 0 {
		t.Fatal("the default map has no room area")
	}
	cm, err := gamemap.Compile(m)
	if err != nil {
		t.Fatal(err)
	}
	w := New(DefaultConfig(), 1, "t", cm, nil, nil)
	revoked := false
	w.RoomGrant = func(areaID string, uid int64) string {
		if revoked {
			return "" // the grant was removed after the player entered
		}
		return "member"
	}
	now := time.Unix(1_000_000, 0)
	reply := make(chan joinResult, 1)
	w.handle(ev{kind: evJoin, info: UserInfo{ID: 7, Name: "Mia", Role: "member"}, reply: reply}, now)
	r := <-reply
	if r.err != nil {
		t.Fatal(r.err)
	}
	p := r.p
	room := &m.Areas[roomIdx]
	px := float64((room.X + 2) * gamemap.TilePx)
	py := float64((room.Y + 2) * gamemap.TilePx)
	p.X, p.Y = px, py
	p.area = w.m.AreaIndexAt(int(px)/gamemap.TilePx, int(py)/gamemap.TilePx)
	if p.area < 0 {
		t.Fatal("the parked position is not inside the room area")
	}
	// reload while the grant still holds: the player stays
	if err := w.doReloadMap(cm, now); err != nil {
		t.Fatal(err)
	}
	if p.X != px || p.Y != py {
		t.Fatalf("a granted player must keep their position: %v,%v", p.X, p.Y)
	}
	// reload after revocation: the player is relocated out of the restricted room
	revoked = true
	if err := w.doReloadMap(cm, now); err != nil {
		t.Fatal(err)
	}
	if p.X == px && p.Y == py {
		t.Fatal("a revoked player standing in a restricted room must be relocated on reload")
	}
}
