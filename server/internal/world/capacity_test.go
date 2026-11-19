package world

import (
	"testing"
	"time"

	"tilework/internal/gamemap"
)

// capacityWorld builds a world whose first room area has the given capacity. `inside`
// players are placed in the room; any further players stay outside at the map spawn.
func capacityWorld(t *testing.T, capacity, inside int) (*World, []*Player, int, int) {
	t.Helper()
	m := gamemap.Default()
	roomIdx, spawnIdx := -1, -1
	for i := range m.Areas {
		if roomIdx < 0 && m.Areas[i].Kind == gamemap.KindRoom {
			roomIdx = i
			m.Areas[i].Access = gamemap.Access{Mode: gamemap.AccessOpen}
			m.Areas[i].Capacity = capacity
		}
		if m.Areas[i].Kind == "reception" {
			spawnIdx = i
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
	now := time.Unix(1_000_000, 0)
	n := inside + 1 // one extra player always joins, placed outside
	players := make([]*Player, 0, n)
	for i := 0; i < n; i++ {
		reply := make(chan joinResult, 1)
		w.handle(ev{kind: evJoin, info: UserInfo{ID: uint32(100 + i), Name: "P", Role: "member"}, reply: reply}, now)
		r := <-reply
		if r.err != nil {
			t.Fatal(r.err)
		}
		players = append(players, r.p)
	}
	room := &m.Areas[roomIdx]
	rx := float64((room.X + 2) * gamemap.TilePx)
	ry := float64((room.Y + 2) * gamemap.TilePx)
	roomIdx = cm.AreaIndexAt(int(rx)/gamemap.TilePx, int(ry)/gamemap.TilePx) // resolve, not assume
	sp := m.Spawn
	for i, p := range players {
		w.occLeave(p)
		if i < inside {
			// physically place the player: reload re-derives areas from pixels, not from p.area
			p.X, p.Y = rx, ry
			w.moveToArea(p, w.m.AreaIndexAt(int(rx)/gamemap.TilePx, int(ry)/gamemap.TilePx))
		} else {
			p.X = float64(sp.X*gamemap.TilePx) + 8
			p.Y = float64(sp.Y*gamemap.TilePx) + 8
			w.moveToArea(p, w.m.AreaIndexAt(sp.X, sp.Y))
		}
	}
	return w, players, roomIdx, spawnIdx
}

// Unlimited areas behave exactly as before: anyone may enter.
func TestAreaCapacityUnlimited(t *testing.T) {
	w, players, roomIdx, _ := capacityWorld(t, 0, 6)
	for i := range players {
		if !w.canEnterArea(players[i], roomIdx) {
			t.Fatalf("player %d must enter an unlimited area", i)
		}
	}
}

// Capacity 1: the occupant keeps moving inside; a second player is denied admission;
// leaving frees the slot.
func TestAreaCapacityOne(t *testing.T) {
	w, players, roomIdx, _ := capacityWorld(t, 1, 1)
	occupant, outsider := players[0], players[1]
	if !w.canEnterArea(occupant, roomIdx) {
		t.Fatal("the sole occupant keeps moving inside")
	}
	if w.canEnterArea(outsider, roomIdx) {
		t.Fatal("a second player must be denied a full capacity-1 area")
	}
	w.occLeave(occupant)
	if !w.canEnterArea(outsider, roomIdx) {
		t.Fatal("leaving frees the capacity slot")
	}
}

// Capacity N admits exactly N occupants; the next admission is denied, one departure
// reopens one slot.
func TestAreaCapacityN(t *testing.T) {
	w, players, roomIdx, _ := capacityWorld(t, 3, 3)
	outsider := players[3]
	if w.canEnterArea(outsider, roomIdx) {
		t.Fatal("the fourth player must be denied a capacity-3 area")
	}
	w.occLeave(players[2])
	if !w.canEnterArea(outsider, roomIdx) {
		t.Fatal("one departure reopens one slot")
	}
}

// Room-group formation respects capacity (defense in depth on top of movement admission).
func TestAreaCapacityRoomGroup(t *testing.T) {
	w, players, roomIdx, _ := capacityWorld(t, 1, 1)
	p, outsider := players[0], players[1]
	p.consent = true
	p.Status = StatusAvailable
	outsider.consent = true
	outsider.Status = StatusAvailable
	base := time.Unix(1_000_000, 0)
	for i := 1; i <= 8; i++ {
		w.proximityPass(base.Add(time.Duration(i) * 2 * time.Second))
	}
	if p.group == nil || !p.group.isRoom {
		t.Fatalf("the occupant must form the room group: %+v", p.group)
	}
	// the outsider never standing inside never joins the room group
	if outsider.group != nil && outsider.group.isRoom {
		t.Fatal("capacity must keep the outsider out of the room group")
	}
	_ = roomIdx
}

// Capacity edits arrive through the map-reload path (map_rev propagation): a lowered
// capacity blocks new admissions without evicting standing occupants.
func TestAreaCapacityReload(t *testing.T) {
	w, players, roomIdx, _ := capacityWorld(t, 0, 4)
	fresh := &Player{ID: 5, Role: "member", area: -1}
	if !w.canEnterArea(fresh, roomIdx) {
		t.Fatal("unlimited before the edit")
	}
	m := gamemap.Default()
	idx := -1
	for i := range m.Areas {
		if m.Areas[i].Kind == gamemap.KindRoom {
			m.Areas[i].Access = gamemap.Access{Mode: gamemap.AccessOpen}
			m.Areas[i].Capacity = 2
			idx = i
			break
		}
	}
	cm, err := gamemap.Compile(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.doReloadMap(cm, time.Unix(1_000_100, 0)); err != nil {
		t.Fatal(err)
	}
	if w.canEnterArea(fresh, roomIdx) {
		t.Fatal("a lowered capacity blocks new admissions")
	}
	for i := 0; i < 4; i++ {
		if p := players[i]; p.area == idx && !w.canEnterArea(p, idx) {
			t.Fatal("an occupant keeps moving inside after the limit drops")
		}
	}
}

// Stage 2: room-group membership is revalidated every pass; a revoked admission (grant
// removed) drops the member from the conversation group without waiting for a reload.
func TestRoomGroupRevocationDropsMember(t *testing.T) {
	w, _, roomIdx, _ := capacityWorld(t, 0, 0)
	// a fresh consenting player with a member grant for the (list-restricted) room
	granted := true
	w.RoomGrant = func(areaID string, uid int64) string {
		if granted && uid == 42 {
			return "member"
		}
		return ""
	}
	m := gamemap.Default()
	for i := range m.Areas {
		if m.Areas[i].Kind == gamemap.KindRoom {
			m.Areas[i].Access = gamemap.Access{Mode: gamemap.AccessList}
			break
		}
	}
	cm, err := gamemap.Compile(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.doReloadMap(cm, time.Unix(1_000_100, 0)); err != nil {
		t.Fatal(err)
	}
	reply := make(chan joinResult, 1)
	w.handle(ev{kind: evJoin, info: UserInfo{ID: 42, Name: "Mia", Role: "member"}, reply: reply}, time.Unix(1_000_000, 0))
	r := <-reply
	if r.err != nil {
		t.Fatal(r.err)
	}
	p := r.p
	room := &m.Areas[roomIdx]
	w.occLeave(p)
	w.moveToArea(p, w.m.AreaIndexAt((room.X+2), (room.Y+2)))
	roomIdx = p.area // the area the player actually stands in
	p.consent = true
	p.Status = StatusAvailable
	base := time.Unix(1_000_000, 0)
	for i := 1; i <= 8; i++ {
		w.proximityPass(base.Add(time.Duration(i) * 2 * time.Second))
	}
	if p.group == nil || !p.group.isRoom {
		t.Fatalf("the granted player joins the restricted room group: %+v", p.group)
	}
	granted = false
	w.proximityPass(base.Add(30 * time.Second))
	if p.group != nil {
		t.Fatal("revoked admission must end room-group membership")
	}
}
