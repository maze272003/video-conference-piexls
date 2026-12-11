package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"tilework/internal/authz"
	"tilework/internal/store"
	"tilework/internal/world"
)

type inMsg struct {
	T     string `json:"t"`
	S     uint32 `json:"s"`
	X     int    `json:"x"`
	Y     int    `json:"y"`
	V     string `json:"v"`
	B     bool   `json:"b"`
	ID    uint32 `json:"id"`
	Scope string `json:"sc"`
	Text  string `json:"text"`
	C     int64  `json:"c"`
	N     int    `json:"n"`
	M     int    `json:"m"`
}

const maxFrame = 2048

func ptrVal(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

func (s *Server) ws(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	var office *store.Office
	if se.OfficeID != nil {
		office, err = s.st.OfficeByID(r.Context(), *se.OfficeID)
	} else {
		// legacy single-office sessions (never bound): the configured default office
		office, err = s.st.OfficeBySlug(r.Context(), s.cfg.OfficeSlug)
	}
	if err != nil || office == nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	// admission is re-checked on EVERY connect: removal from the organization/team,
	// workspace archival, or suspension must cut off retained sessions immediately.
	if office.Archived {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if ok, aerr := s.st.CanJoinWorkspace(r.Context(), office.OrgID, office.ID, se.UserID); aerr != nil || !ok {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	// organization-aware workspace authorization replaces the legacy office role where the
	// office belongs to an organization: org admins and team owners/admins administer, guests
	// stay restricted (the world enforces per-area access from this role).
	role := se.Role // legacy office membership (join flow, office promotions)
	orgRole := ""
	if office.OrgID > 0 {
		teamRole := ""
		if office.TeamID > 0 {
			teamRole, _ = s.st.TeamRole(r.Context(), office.OrgID, office.TeamID, se.UserID)
		}
		orgRole = se.OrgRole
		if office.OrgID != ptrVal(se.OrgID) || se.OrgRole == "" {
			if or, oerr := s.st.OrgRole(r.Context(), office.OrgID, se.UserID); oerr == nil {
				orgRole = or
			}
		}
		// both sources grant admin: office promotions and org/team roles stay compatible
		role = authz.MergeWorkspaceRole(role, authz.EffectiveWorkspaceRole(orgRole, teamRole))
	}
	// office map editor: the world's merged admin, or a plain org member holding the
	// per-member grant (docs/oauth-admin-authz-plan.md §3.3)
	mapEdit := role == "admin"
	if office.OrgID > 0 && !mapEdit {
		if _, flag, ferr := s.st.OrgMemberInfo(r.Context(), office.OrgID, se.UserID); ferr == nil && flag && orgRole == "member" {
			mapEdit = true
		}
	}
	wd, err := s.worldFor(office)
	if err != nil {
		s.log.Error("world", "err", err)
		http.Error(w, "unavailable", http.StatusInternalServerError)
		return
	}
	opts := &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled}
	if len(s.cfg.AllowedOrigins) > 0 {
		opts.OriginPatterns = s.cfg.AllowedOrigins
	}
	c, err := websocket.Accept(w, r, opts)
	if err != nil {
		return // Accept already replied
	}
	c.SetReadLimit(maxFrame)
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()

	// The world calls this synchronously, right before it closes the outbound channel, so the writer
	// below always knows the reason when it sees the channel close. It must stay non-blocking.
	var closeReason atomic.Uint32
	lastX, lastY := se.LastX, se.LastY
	if office.OrgID > 0 {
		if x, y, ok, perr := s.st.WorkspacePosition(r.Context(), office.ID, se.UserID); perr == nil && ok {
			lastX, lastY = &x, &y
		} else {
			lastX, lastY = nil, nil // never leak another workspace's coordinates
		}
	}
	conn, err := wd.Join(ctx, world.UserInfo{ID: uint32(se.UserID), Name: se.Name, Avatar: se.Avatar, Role: role, MapEdit: mapEdit,
		LastX: lastX, LastY: lastY}, func(reason world.KickReason) { closeReason.Store(uint32(reason)) })
	if err != nil {
		c.Close(websocket.StatusTryAgainLater, "office unavailable")
		return
	}
	defer func() {
		dctx, dc := context.WithTimeout(s.ctx, time.Second)
		conn.Detach(dctx)
		dc()
	}()

	// writer
	go func() {
		defer cancel()
		for {
			select {
			case b, ok := <-conn.Out:
				if !ok {
					switch world.KickReason(closeReason.Load()) {
					case world.KickReplaced:
						c.Close(websocket.StatusCode(4001), "replaced by a newer connection")
					case world.KickEvicted:
						c.Close(websocket.StatusCode(4003), "removed by an administrator or role changed")
					case world.KickSlow:
						c.Close(websocket.StatusCode(4002), "client too slow")
					default:
						c.Close(websocket.StatusTryAgainLater, "closed by server")
					}
					return
				}
				wctx, wc := context.WithTimeout(ctx, 5*time.Second)
				err := c.Write(wctx, websocket.MessageText, b)
				wc()
				if err != nil {
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()

	// keepalive
	go func() {
		t := time.NewTicker(25 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-t.C:
				pctx, pc := context.WithTimeout(ctx, 10*time.Second)
				err := c.Ping(pctx)
				pc()
				if err != nil {
					cancel()
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()

	inputRL := newConnBucket(40, 80)
	ctrlRL := newConnBucket(10, 30)
	chatRL := newConnBucket(3, 8)
	boardRL := newConnBucket(60, 120)
	trRL := newConnBucket(2, 6) // final transcript lines, one utterance at a time
	strikes := 0
	var m inMsg
	for {
		typ, data, err := c.Read(ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageText {
			continue
		}
		now := time.Now()
		m = inMsg{}
		if err := json.Unmarshal(data, &m); err != nil {
			strikes++
			if strikes > 20 {
				c.Close(websocket.StatusPolicyViolation, "invalid messages")
				return
			}
			continue
		}
		rl := ctrlRL
		switch m.T {
		case "in":
			rl = inputRL
		case "chat":
			rl = chatRL
		case "tr":
			rl = trRL
		case "wb":
			rl = boardRL
		}
		if !rl.allow(now) {
			strikes++
			if strikes > 200 {
				c.Close(websocket.StatusPolicyViolation, "rate limit")
				return
			}
			continue
		}
		switch m.T {
		case "in":
			if m.X < -1 || m.X > 1 || m.Y < -1 || m.Y > 1 {
				continue
			}
			conn.Input(ctx, m.S, int8(m.X), int8(m.Y), m.B)
		case "go":
			conn.GoTo(ctx, m.X, m.Y, m.ID)
		case "st":
			conn.SetStatus(ctx, m.V, m.M)
		case "consent":
			conn.SetConsent(ctx, m.B)
		case "chat":
			if len(m.Text) > 4*world.DefaultConfig().MaxChatRune {
				continue
			}
			conn.Chat(ctx, m.Scope, m.ID, m.Text)
		case "tr":
			if len(m.Text) > 600 {
				continue
			}
			conn.Transcript(ctx, m.Text)
		case "loc":
			conn.Locate(ctx, m.ID)
		case "emo":
			conn.Emote(ctx, m.N)
		case "hand":
			conn.Hand(ctx, m.B)
		case "note":
			if len(m.Text) > 400 {
				continue
			}
			conn.Note(ctx, m.Text)
		case "wave":
			conn.Wave(ctx, m.ID)
		case "use":
			conn.Use(ctx, m.X, m.Y)
		case "fol":
			conn.Follow(ctx, m.ID)
		case "lead":
			conn.Lead(ctx, m.ID)
		case "lock":
			conn.Lock(ctx, m.B)
		case "knock":
			conn.Knock(ctx, m.N)
		case "kans":
			conn.KnockAnswer(ctx, m.ID, m.B)
		case "wb":
			var wb world.BoardMsg
			if json.Unmarshal(data, &wb) == nil {
				conn.Board(ctx, &wb)
			}
		case "sync":
			conn.Sync(ctx)
		case "tok":
			conn.RequestToken(ctx)
		case "ping":
			wctx, wc := context.WithTimeout(ctx, 2*time.Second)
			c.Write(wctx, websocket.MessageText, []byte(`{"t":"pong","c":`+strconv.FormatInt(m.C, 10)+`}`))
			wc()
		}
	}
}

var _ = store.ErrNotFound
