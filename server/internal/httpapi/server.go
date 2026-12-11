// Package httpapi wires HTTP endpoints, WebSocket sessions, health checks and metrics.
package httpapi

import (
	"tilework/internal/authz"

	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"tilework/internal/config"
	"tilework/internal/gamemap"
	"tilework/internal/media"
	"tilework/internal/store"
	"tilework/internal/world"
)

const cookieName = "tilework_session"

type Server struct {
	cfg   *config.Config
	log   *slog.Logger
	st    *store.Store
	media *media.Client
	ctx   context.Context

	mu     sync.Mutex
	worlds map[int64]*world.World
	wstop  map[int64]context.CancelFunc

	posQ chan posSave

	grantMu    sync.RWMutex
	roomGrants map[int64]*roomGrantSnapshot
	chatQ      chan chatSave
	boardQ     chan boardSave
	auditQ     chan actionSave
	recEndQ    chan recEnd
	workers    sync.WaitGroup

	inst     string // installation id, namespaces SFU rooms
	authLim  *limiter
	orgLim   *limiter
	joinLim  *limiter
	mapLim   *limiter
	profLim  *limiter
	adminLim *limiter
	annLim   *limiter
	demoLim  *limiter
	recLim   *limiter
}

type chatSave struct {
	office, user int64
	text         string
	ts           int64
}

type boardSave struct {
	office int64
	key    string
	data   []byte
}

type actionSave struct {
	office, org    int64
	actor          int64
	action, target string
}

type posSave struct {
	office, user int64
	x, y         float64
}

// recEnd is the world-initiated end of a recording (area or access changed on reload).
type recEnd struct {
	office int64
	area   string
	recID  int64
	reason string
}

func New(ctx context.Context, cfg *config.Config, log *slog.Logger, st *store.Store, md *media.Client) *Server {
	// authLim burst stays fixed; the refill rate is TILEWORK_AUTH_RATE (default 0.5/s)
	// — load-test knob, not production tuning.
	s := &Server{cfg: cfg, log: log, st: st, media: md, ctx: ctx, worlds: map[int64]*world.World{}, wstop: map[int64]context.CancelFunc{},
		posQ: make(chan posSave, 1024), roomGrants: map[int64]*roomGrantSnapshot{}, chatQ: make(chan chatSave, 256), boardQ: make(chan boardSave, 64), recEndQ: make(chan recEnd, 64), authLim: newLimiter(cfg.AuthRate, 10), orgLim: newLimiter(0.2, 5), joinLim: newLimiter(float64(cfg.JoinRate), float64(cfg.JoinRate)*2), mapLim: newLimiter(1, 5), profLim: newLimiter(0.5, 5), adminLim: newLimiter(5, 20), annLim: newLimiter(1.0/15, 2)}
	if id, err := st.InstanceID(ctx); err == nil {
		s.inst = id
	} else {
		log.Error("instance id", "err", err)
	}
	s.auditQ = make(chan actionSave, 128)
	s.demoLim = newLimiter(0.2, 5)  // demo: about one new account per 5 s per IP, burst 5
	s.recLim = newLimiter(1.0/6, 3) // recording start/stop: one burst of 3, then 1 per 6 s
	s.workers.Add(1)
	go func() { defer s.workers.Done(); s.savePositions(ctx) }()
	go s.reconcileMedia(ctx)
	go s.pollEgress(ctx)
	go s.janitor(ctx)
	if cfg.Demo {
		if err := s.demoStartup(ctx); err != nil {
			log.Error("demo startup", "err", err)
		}
		go s.demoLoop(ctx)
	}
	return s
}

func (s *Server) savePositions(ctx context.Context) {
	for {
		// cancellation has priority over queued work: every store write under the dead
		// server context fails, so once ctx is done rows must never be consumed by the
		// normal loop — they go to drainQueues' fresh bounded context instead.
		select {
		case <-ctx.Done():
			s.drainQueues(5 * time.Second)
			return
		default:
		}
		select {
		case b := <-s.boardQ:
			s.saveBoardRow(ctx, b)
		case a := <-s.auditQ:
			s.saveAuditRow(ctx, a)
		case c := <-s.chatQ:
			s.saveChatRow(ctx, c)
		case p := <-s.posQ:
			s.savePositionRow(ctx, p)
		case e := <-s.recEndQ:
			s.finishEndedRecording(ctx, e)
		case <-ctx.Done():
			s.drainQueues(5 * time.Second)
			return
		}
	}
}

func (s *Server) saveBoardRow(ctx context.Context, b boardSave) {
	if err := s.st.SaveBoard(ctx, b.office, b.key, b.data); err != nil {
		s.log.Error("save whiteboard", "err", err) // never log the strokes
	}
}

func (s *Server) saveAuditRow(ctx context.Context, a actionSave) {
	if err := s.st.Audit(ctx, a.org, a.office, a.actor, a.action, 0, a.target, ""); err != nil {
		s.log.Error("audit action", "err", err)
	}
}

func (s *Server) saveChatRow(ctx context.Context, c chatSave) {
	if err := s.st.AppendChat(ctx, c.office, c.user, c.text, c.ts); err != nil {
		s.log.Error("save chat", "err", err) // never log the message text
	}
}

func (s *Server) savePositionRow(ctx context.Context, p posSave) {
	if err := s.st.SavePosition(ctx, p.office, p.user, p.x, p.y); err != nil {
		s.log.Error("save last position", "err", err)
	}
}

// drainQueues persists everything already queued at shutdown under a fresh bounded
// context (the server context is dead by then). Producers stop before it runs; the one
// row in flight when cancel hit is lost — a bounded, documented loss. Queues stay
// bounded (invariant 4): no channel or buffer changes.
func (s *Server) drainQueues(howLong time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), howLong)
	defer cancel()
	deadline := time.Now().Add(howLong)
	for time.Now().Before(deadline) {
		select {
		case b := <-s.boardQ:
			s.saveBoardRow(ctx, b)
		case a := <-s.auditQ:
			s.saveAuditRow(ctx, a)
		case c := <-s.chatQ:
			s.saveChatRow(ctx, c)
		case p := <-s.posQ:
			s.savePositionRow(ctx, p)
		case e := <-s.recEndQ:
			s.finishEndedRecording(ctx, e)
		default:
			return // drained
		}
	}
}

// worldIfLoaded returns the live world for an office without starting one (nil when idle).
func (s *Server) worldIfLoaded(officeID int64) *world.World {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.worlds[officeID]
}

// forgetWorld stops and removes a live world (workspace deletion).
func (s *Server) forgetWorld(officeID int64) {
	s.mu.Lock()
	stop, ok := s.wstop[officeID]
	delete(s.worlds, officeID)
	delete(s.wstop, officeID)
	s.mu.Unlock()
	if ok {
		stop()
	}
}

// worldFor lazily starts the simulation goroutine for an office.
// roomGrants caches one snapshot per office; refreshed by reloadWorkspaceMap after every
// map or permission mutation. The movement path only reads the snapshot.
func (s *Server) roomGrantSnapshotFor(o *store.Office) *roomGrantSnapshot {
	s.grantMu.RLock()
	snap, ok := s.roomGrants[o.ID]
	s.grantMu.RUnlock()
	if ok {
		return snap
	}
	fresh := s.roomGrantsFor(s.ctx, o.ID)
	s.grantMu.Lock()
	s.roomGrants[o.ID] = fresh
	s.grantMu.Unlock()
	return fresh
}

func (s *Server) invalidateRoomGrants(officeID int64) {
	s.grantMu.Lock()
	delete(s.roomGrants, officeID)
	s.grantMu.Unlock()
}

func (s *Server) worldFor(o *store.Office) (*world.World, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return nil, s.ctx.Err()
	}
	if w, ok := s.worlds[o.ID]; ok {
		return w, nil
	}
	var m gamemap.Map
	if err := json.Unmarshal([]byte(o.MapJSON), &m); err != nil {
		return nil, fmt.Errorf("office %d map: %w", o.ID, err)
	}
	cm, err := gamemap.Compile(&m)
	if err != nil {
		return nil, fmt.Errorf("office %d map: %w", o.ID, err)
	}
	wc := world.DefaultConfig()
	wc.TickHz, wc.AOICells, wc.MaxPlayers = s.cfg.TickHz, s.cfg.AOICells, s.cfg.MaxPlayers
	wc.Prox.MaxGroup = s.cfg.MaxGroup
	w := world.New(wc, o.ID, o.Name, cm, s.media, s.log.With("office", o.ID))
	// centralized room permissions: the resolver reads the cached snapshot only (the
	// movement path must stay allocation-free); grant mutations invalidate + reload.
	w.RoomGrant = func(areaID string, uid int64) string { return s.roomGrantSnapshotFor(o).areas[areaID][uid] }
	if s.inst != "" {
		w.RoomPrefix = s.inst + ".o" + strconv.FormatInt(o.ID, 10)
	}
	if rows, err := s.st.RecentChat(s.ctx, o.ID, 100); err == nil {
		h := make([]world.ChatEntry, 0, len(rows))
		for _, r := range rows {
			h = append(h, world.ChatEntry{From: uint32(r.UserID), Name: r.Name, Text: r.Text, TS: r.TS})
		}
		w.SeedChat(h)
	} else {
		s.log.Error("load chat history", "err", err)
	}
	// restart re-adoption (plan §2.1 N2): a recording that outlived the app restart keeps
	// its banner state for joiners; the egress poll finalizes or fails the row
	if s.recordingEnabled() {
		if run, err := s.st.RunningRecordingsForOffice(s.ctx, o.ID); err == nil {
			states := make([]world.RecState, 0, len(run))
			for _, rec := range run {
				name := s.st.UserNameByID(s.ctx, rec.StartedBy)
				states = append(states, world.RecState{ID: rec.ID, AreaID: rec.AreaID, By: uint32(rec.StartedBy), Name: name,
					Since: time.Unix(rec.StartedAt, 0)})
			}
			w.SeedRecordings(states)
		}
	}
	w.RecEnabled = s.recordingEnabled()
	w.Ver = s.cfg.Version
	w.OnRecordingEnd = func(officeID int64, areaID string, recID int64, reason string) {
		// the world never blocks: finalize on the worker pool through the egress job queue
		select {
		case s.recEndQ <- recEnd{office: officeID, area: areaID, recID: recID, reason: reason}:
		default:
			// dropped on a degraded path: the egress poll's lost-state sweep is the
			// backstop (it fails rows the world no longer knows)
			s.log.Error("recording end queue full")
		}
	}
	if boards, err := s.st.LoadBoards(s.ctx, o.ID); err == nil {
		w.SeedBoards(boards)
	} else {
		s.log.Error("load whiteboards", "err", err)
	}
	w.OnBoardSave = func(office int64, key string, data []byte, final bool) bool {
		if final { // shutting down: the writer goroutine is gone, write here
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			return s.st.SaveBoard(ctx, office, key, data) == nil
		}
		select {
		case s.boardQ <- boardSave{office, key, data}:
			return true
		default:
			return false // busy: the world keeps the board dirty and tries again
		}
	}
	w.OnTranscript = func(officeID int64, areaID string, from uint32, name, text string, ts int64) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		orgID := int64(0)
		if o, err := s.st.OfficeOrg(ctx, officeID); err == nil {
			orgID = o
		}
		if err := s.st.SaveTranscript(ctx, orgID, officeID, areaID, int64(from), text, ts); err != nil {
			s.log.Error("save transcript", "err", err)
		}
	}
	w.OnChat = func(office int64, from uint32, text string, ts int64) {
		select {
		case s.chatQ <- chatSave{office, int64(from), text, ts}:
		default: // history is best effort; never block the world loop
		}
	}
	w.OnAction = func(office int64, actor uint32, action, target string) {
		select {
		case s.auditQ <- actionSave{office: office, org: o.OrgID, actor: int64(actor), action: action, target: target}:
		default:
			s.log.Error("audit queue full")
		}
	}
	w.OnLeave = func(office int64, user uint32, x, y float64) {
		select {
		case s.posQ <- posSave{office, int64(user), x, y}:
		default:
		}
	}
	runCtx, stopWorld := context.WithCancel(s.ctx)
	s.workers.Add(1)
	go func() { defer s.workers.Done(); defer stopWorld(); w.Run(runCtx) }()
	s.wstop[o.ID] = stopWorld
	s.worlds[o.ID] = w
	return w, nil
}

// Wait waits for world final snapshots after cancellation, before the database is closed or the process exits.
func (s *Server) Wait(ctx context.Context) error {
	done := make(chan struct{})
	go func() { s.workers.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("GET /readyz", s.ready)
	mux.HandleFunc("GET /metrics", s.metrics)
	mux.HandleFunc("POST /api/auth/register", s.register)
	mux.HandleFunc("POST /api/auth/login", s.login)
	mux.HandleFunc("POST /api/auth/logout", s.logout)
	mux.HandleFunc("POST /api/auth/recover", s.recoverAccount)
	mux.HandleFunc("GET /api/auth/oauth/{provider}/start", s.oauthStart)
	mux.HandleFunc("GET /api/auth/oauth/{provider}/callback", s.oauthCallback)
	mux.HandleFunc("POST /api/orgs", s.createOrg)
	mux.HandleFunc("GET /api/orgs/{org}", s.getOrg)
	mux.HandleFunc("PATCH /api/orgs/{org}", s.patchOrg)
	mux.HandleFunc("GET /api/orgs/{org}/members", s.listOrgMembers)
	mux.HandleFunc("POST /api/orgs/{org}/onboarding/complete", s.completeOnboarding)
	mux.HandleFunc("GET /api/orgs/{org}/teams", s.listTeams)
	mux.HandleFunc("POST /api/orgs/{org}/teams", s.createTeam)
	mux.HandleFunc("GET /api/orgs/{org}/teams/{team}", s.getTeam)
	mux.HandleFunc("PATCH /api/orgs/{org}/teams/{team}", s.patchTeam)
	mux.HandleFunc("DELETE /api/orgs/{org}/teams/{team}", s.deleteTeam)
	mux.HandleFunc("POST /api/orgs/{org}/teams/{team}/status", s.setTeamStatus)
	mux.HandleFunc("GET /api/orgs/{org}/teams/{team}/members", s.listTeamMembers)
	mux.HandleFunc("POST /api/orgs/{org}/invitations", s.createInvitation)
	mux.HandleFunc("GET /api/orgs/{org}/invitations", s.listInvitations)
	mux.HandleFunc("POST /api/orgs/{org}/invitations/{invitation}/resend", s.resendInvitation)
	mux.HandleFunc("DELETE /api/orgs/{org}/invitations/{invitation}", s.revokeInvitation)
	mux.HandleFunc("GET /api/invitations/{token}", s.previewInvitation)
	mux.HandleFunc("GET /api/orgs/{org}/join-info", s.joinInfo)
	mux.HandleFunc("POST /api/orgs/{org}/join-requests", s.createJoinRequest)
	mux.HandleFunc("GET /api/orgs/{org}/join-requests", s.orgJoinRequests)
	mux.HandleFunc("POST /api/orgs/{org}/join-requests/{id}/approve", s.approveJoinRequest)
	mux.HandleFunc("POST /api/orgs/{org}/join-requests/{id}/reject", s.rejectJoinRequest)
	mux.HandleFunc("GET /api/me/join-requests", s.myJoinRequests)
	mux.HandleFunc("POST /api/join-requests/{id}/cancel", s.cancelJoinRequest)
	mux.HandleFunc("GET /api/notifications", s.listNotifications)
	mux.HandleFunc("GET /api/notifications/unread", s.unreadCount)
	mux.HandleFunc("POST /api/notifications/{id}/read", s.markNotificationRead)
	mux.HandleFunc("POST /api/notifications/read-all", s.markAllNotificationsRead)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces/{workspace}/rooms/{room}", s.roomInfo)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/members", s.listRoomMembers)
	mux.HandleFunc("POST /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/members", s.addRoomMember)
	mux.HandleFunc("PATCH /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/members/{user}", s.changeRoomMemberRole)
	mux.HandleFunc("DELETE /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/members/{user}", s.removeRoomMember)
	mux.HandleFunc("POST /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/recordings", s.startRecording)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/recordings", s.listRoomRecordings)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/transcripts", s.listRoomTranscripts)
	mux.HandleFunc("POST /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/recordings/{recording}/stop", s.stopRecording)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces/{workspace}/rooms/{room}/recordings/{recording}/media", s.recordingMedia)
	mux.HandleFunc("GET /api/orgs/{org}/recordings", s.listOrgRecordings)
	mux.HandleFunc("GET /api/orgs/{org}/recordings/{id}/media", s.orgRecordingMedia)
	mux.HandleFunc("DELETE /api/orgs/{org}/recordings/{id}", s.deleteRecording)
	mux.HandleFunc("POST /api/invitations/{token}/accept", s.acceptInvitation)
	mux.HandleFunc("POST /api/orgs/{org}/teams/{team}/members", s.addTeamMember)
	mux.HandleFunc("PATCH /api/orgs/{org}/teams/{team}/members/{user}", s.changeTeamMemberRole)
	mux.HandleFunc("DELETE /api/orgs/{org}/teams/{team}/members/{user}", s.removeTeamMember)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces", s.listWorkspaces)
	mux.HandleFunc("POST /api/orgs/{org}/workspaces", s.createWorkspace)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces/{workspace}", s.getWorkspace)
	mux.HandleFunc("PATCH /api/orgs/{org}/workspaces/{workspace}", s.patchWorkspace)
	mux.HandleFunc("DELETE /api/orgs/{org}/workspaces/{workspace}", s.deleteWorkspace)
	mux.HandleFunc("POST /api/orgs/{org}/workspaces/{workspace}/enter", s.enterWorkspace)
	mux.HandleFunc("GET /api/orgs/{org}/workspaces/{workspace}/rooms", s.listRooms)
	mux.HandleFunc("GET /api/orgs/{org}/presence", s.orgPresence)
	mux.HandleFunc("GET /api/platform/overview", s.platformOverview)
	mux.HandleFunc("GET /api/platform/orgs", s.platformOrgs)
	mux.HandleFunc("GET /api/platform/users", s.platformUsers)
	mux.HandleFunc("GET /api/platform/audit", s.platformAudit)
	mux.HandleFunc("GET /api/platform/health", s.platformHealth)
	mux.HandleFunc("POST /api/platform/orgs/{org}/suspend", s.platformSuspend)
	mux.HandleFunc("POST /api/platform/orgs/{org}/reactivate", s.platformReactivate)
	mux.HandleFunc("POST /api/orgs/{org}/workspaces/{workspace}/rooms", s.createRoom)
	mux.HandleFunc("PATCH /api/orgs/{org}/workspaces/{workspace}/rooms/{room}", s.patchRoom)
	mux.HandleFunc("DELETE /api/orgs/{org}/workspaces/{workspace}/rooms/{room}", s.deleteRoom)
	mux.HandleFunc("GET /api/orgs/{org}/departments", s.listDepartments)
	mux.HandleFunc("POST /api/orgs/{org}/departments", s.createDepartment)
	mux.HandleFunc("GET /api/orgs/{org}/departments/{dept}", s.getDepartment)
	mux.HandleFunc("PATCH /api/orgs/{org}/departments/{dept}", s.patchDepartment)
	mux.HandleFunc("DELETE /api/orgs/{org}/departments/{dept}", s.deleteDepartment)
	mux.HandleFunc("GET /api/orgs/{org}/departments/{dept}/members", s.listDepartmentMembers)
	mux.HandleFunc("POST /api/orgs/{org}/departments/{dept}/members", s.addDepartmentMember)
	mux.HandleFunc("DELETE /api/orgs/{org}/departments/{dept}/members/{user}", s.removeDepartmentMember)
	mux.HandleFunc("POST /api/orgs/{org}/switch", s.switchOrg)
	mux.HandleFunc("POST /api/join", s.join)
	mux.HandleFunc("POST /api/invites", s.createInvite)
	mux.HandleFunc("GET /api/admin/members", s.listMembers)
	mux.HandleFunc("PATCH /api/admin/members/{id}", s.patchMember)
	mux.HandleFunc("DELETE /api/admin/members/{id}", s.deleteMember)
	mux.HandleFunc("GET /api/admin/invites", s.listInvites)
	mux.HandleFunc("DELETE /api/admin/invites/{id}", s.revokeInvite)
	mux.HandleFunc("GET /api/admin/audit", s.listAudit)
	mux.HandleFunc("POST /api/admin/announce", s.announce)
	mux.HandleFunc("GET /api/admin/map", s.getFullMap)
	mux.HandleFunc("PUT /api/map", s.putMap)
	mux.HandleFunc("PUT /api/profile", s.putProfile)
	mux.HandleFunc("GET /api/me", s.me)
	mux.HandleFunc("GET /ws", s.ws)
	if s.cfg.StaticDir != "" {
		mux.Handle("/", spa(s.cfg.StaticDir))
	}
	return s.secureHeaders(mux)
}

func (s *Server) secureHeaders(h http.Handler) http.Handler {
	// The SPA ships without inline <script>/<style> tags; React's per-element style
	// attributes still need style 'unsafe-inline'. LiveKit media arrive as blob:.
	csp := s.csp()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hd := w.Header()
		hd.Set("X-Content-Type-Options", "nosniff")
		hd.Set("Referrer-Policy", "same-origin")
		hd.Set("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()")
		hd.Set("Content-Security-Policy", csp)
		hd.Set("X-Frame-Options", "DENY")
		if s.cfg.Env == "production" {
			// TLS terminates at the proxy in production; tell browsers to stay on HTTPS
			hd.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		h.ServeHTTP(w, r)
	})
}

// csp derives the Content-Security-Policy from the configuration: only the configured
// SFU host is connectable (in all four schemes), never a hardcoded tenant URL or a bare
// scheme wildcard. img-src/frame-src allow https: for the documented embedded-sites and
// images workspace objects — the sandbox (no allow-same-origin) and the ObjectDialog
// click-gate remain the isolation control (ADR 0027).
func (s *Server) csp() string {
	connect := "'self'"
	if h := mediaHost(s.cfg.LiveKitURL); h != "" {
		// the configured SFU host in all four schemes: the client is handed the URL
		// verbatim, some deployments rewrite the scheme at the proxy, and the LiveKit
		// SDK's signal-error handler probes the same origin over plain HTTP(S)
		// (/rtc/v1/validate?join_request=...) to learn why a connection failed —
		// blocking that surfaced as browser console errors while media still flowed
		connect += " ws://" + h + " wss://" + h + " http://" + h + " https://" + h
	}
	if s.cfg.AllowSpeech {
		// opt-in (TILEWORK_ALLOW_SPEECH=1): Chrome's built-in Web Speech recognition.
		// The endpoint is Google-internal and may change — documented as best-effort.
		connect += " https://www.google.com/speech-api/"
	}
	return "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
		"img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src " + connect + "; " +
		"font-src 'self'; worker-src 'self' blob:; frame-src 'self' https:; frame-ancestors 'none'; " +
		"base-uri 'self'; form-action 'self'; object-src 'none'"
}

// mediaHost returns host:port of the configured media URL, or "" when unset/unparseable.
func mediaHost(u string) string {
	p, err := url.Parse(strings.TrimSpace(u))
	if err != nil || p.Host == "" {
		return ""
	}
	return p.Host
}

func spa(dir string) http.Handler {
	fsrv := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := filepath.Join(dir, filepath.Clean("/"+r.URL.Path))
		if fi, err := os.Stat(p); err != nil || fi.IsDir() {
			if !strings.HasPrefix(r.URL.Path, "/assets/") {
				http.ServeFile(w, r, filepath.Join(dir, "index.html"))
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		fsrv.ServeHTTP(w, r)
	})
}

func (s *Server) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.st.DB.PingContext(ctx); err != nil {
		http.Error(w, "db unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Write([]byte("ready"))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func (s *Server) setCookie(w http.ResponseWriter, tok string) {
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: tok, Path: "/", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: !s.cfg.Dev(), MaxAge: int(s.cfg.SessionTTL.Seconds())})
}

type joinReq struct {
	Name   string          `json:"name"`
	Avatar json.RawMessage `json:"avatar"`
	Invite string          `json:"invite"`
}

// join creates a member. In production an invite is mandatory; in dev an invite-less join is allowed
// (the first member of an office becomes admin) to keep local development friction-free.
func (s *Server) join(w http.ResponseWriter, r *http.Request) {
	if !s.joinLim.Allow(s.clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req joinReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	name := store.CleanName(req.Name)
	if name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name required"})
		return
	}
	var o *store.Office
	forced := ""
	var err error
	switch {
	case req.Invite != "":
		inv, ierr := s.st.ConsumeInvite(r.Context(), req.Invite)
		if ierr != nil {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "invite invalid, expired or exhausted"})
			return
		}
		forced = inv.Role
		o, err = s.st.OfficeByID(r.Context(), inv.OfficeID)
	case s.cfg.Demo:
		// Public sandbox: no invite, always a plain member (never the office's first admin), tight per-IP limit.
		if !s.demoLim.Allow(s.clientIP(r)) {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
			return
		}
		forced = "member"
		o, err = s.st.OfficeBySlug(r.Context(), s.cfg.OfficeSlug)
	case s.cfg.Dev():
		o, err = s.st.OfficeBySlug(r.Context(), s.cfg.OfficeSlug)
	default:
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "join requires an invite"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "office unavailable"})
		return
	}
	// A signed-in account joins as itself: the membership is attached to the existing user.
	if c, cerr := r.Cookie(cookieName); cerr == nil {
		if se, serr := s.st.LookupSession(r.Context(), c.Value); serr == nil {
			role, aerr := s.st.EnsureMember(r.Context(), o.ID, se.UserID, forced)
			if aerr != nil {
				s.log.Error("attach member", "err", aerr)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
				return
			}
			joinedName := se.Name
			if name != "" { // the join form may refine name and avatar for this office
				joinedName = name
				_ = s.st.UpdateProfile(r.Context(), se.UserID, name, NormalizeAvatar(req.Avatar))
			}
			if berr := s.st.BindSessionOffice(r.Context(), c.Value, o.ID); berr != nil {
				s.log.Error("bind session", "err", berr)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
				return
			}
			if req.Invite != "" {
				s.audit(r, &store.Session{UserID: se.UserID, OfficeID: &o.ID}, "member.join", se.UserID, joinedName, "role="+role)
			}
			writeJSON(w, http.StatusOK, map[string]any{"id": se.UserID, "name": joinedName, "role": role})
			return
		}
	}
	uid, role, err := s.st.AddMember(r.Context(), o.ID, name, NormalizeAvatar(req.Avatar), forced)
	if err != nil {
		s.log.Error("add member", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	tok, err := s.st.CreateSession(r.Context(), uid, o.ID, s.cfg.SessionTTL)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.setCookie(w, tok)
	if req.Invite != "" {
		s.audit(r, &store.Session{UserID: uid, OfficeID: &o.ID}, "member.join", uid, name, "role="+role)
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": uid, "name": name, "role": role})
}

func (s *Server) session(r *http.Request) (*store.Session, error) {
	c, err := r.Cookie(cookieName)
	if err != nil {
		return nil, store.ErrNotFound
	}
	return s.st.LookupSession(r.Context(), c.Value)
}

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": false, "auth": s.authMethods(), "dev": s.cfg.Dev(), "demo": s.demoInfo()})
		return
	}
	orgs, oerr := s.st.OrganizationsForUser(r.Context(), se.UserID)
	if oerr != nil {
		s.log.Error("orgs for user", "err", oerr)
		orgs = nil
	}
	_, isPlatform := s.platformAdmin(r)
	var activeOrg map[string]any
	for i, o := range orgs {
		if se.OrgID != nil && o.ID == *se.OrgID {
			activeOrg = map[string]any{"id": o.ID, "slug": o.Slug, "name": o.Name, "myRole": o.Role}
			orgs[i].Role = o.Role
		}
	}
	// write-once heal (plan §3.1): sessions created before the org binding existed (SSO
	// sign-ins of org members without a legacy office membership) get their org bound.
	// Scoped: only office-unbound sessions or org-less offices, only onto an active org
	// picked like the login path — an office-bound session of a foreign org must stay on
	// the legacy admin surface (docs/oauth-admin-authz-plan.md §3.2).
	var healOrgID int64
	var healOrgRole string
	if se.OrgID == nil {
		if id, ok := s.st.FirstOrgOfUser(r.Context(), se.UserID); ok {
			for _, o := range orgs {
				if o.ID != id {
					continue
				}
				if o.Status != "active" {
					break
				}
				healOrgID = o.ID
				healOrgRole = o.Role
				if se.OfficeID != nil {
					if office, oerr := s.st.OfficeByID(r.Context(), *se.OfficeID); oerr == nil && office.OrgID > 0 {
						healOrgID = 0 // office-bound to an org-backed office: keep the legacy admin surface
					}
				}
				break
			}
		}
	}
	if se.OrgID != nil {
		if o, err := s.st.OrganizationByID(r.Context(), *se.OrgID); err == nil {
			if activeOrg == nil {
				activeOrg = map[string]any{"id": o.ID, "slug": o.Slug, "name": o.Name}
			}
			activeOrg["onboardingDone"] = o.OnboardingDone
			if step, serr := s.st.OnboardingStep(r.Context(), o.ID); serr == nil {
				activeOrg["onboardingStep"] = step
			}
			activeOrg["status"] = o.Status
		}
	} else if healOrgID > 0 {
		// write-once heal: bind the session's org and answer with the enriched activeOrg
		if c, cerr := r.Cookie(cookieName); cerr == nil {
			if err := s.st.BindSessionOrg(r.Context(), c.Value, healOrgID); err == nil {
				if o, oerr := s.st.OrganizationByID(r.Context(), healOrgID); oerr == nil {
					activeOrg = map[string]any{"id": o.ID, "slug": o.Slug, "name": o.Name, "myRole": healOrgRole}
					activeOrg["onboardingDone"] = o.OnboardingDone
					if step, serr := s.st.OnboardingStep(r.Context(), o.ID); serr == nil {
						activeOrg["onboardingStep"] = step
					}
					activeOrg["status"] = o.Status
					for oi := range orgs {
						if orgs[oi].ID == healOrgID {
							orgs[oi].Role = healOrgRole
							break
						}
					}
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"authenticated": true, "id": se.UserID, "name": se.Name, "role": se.Role,
		"inOffice": se.OfficeID != nil, "avatar": se.Avatar, "auth": s.authMethods(), "dev": s.cfg.Dev(), "demo": s.demoInfo(),
		"orgs": orgs, "activeOrg": activeOrg, "platformAdmin": isPlatform})
}

type inviteReq struct {
	Role    string `json:"role"`
	MaxUses int    `json:"maxUses"`
	Hours   int    `json:"hours"`
	Email   string `json:"email"`
}

// createInvite lets an office admin mint an invite link with explicit access controls.
func (s *Server) createInvite(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	// invite surface branch (plan §3.2): org-bound admins with the invite permission
	// create ORG invitations mapped into the same response shape; org-less office
	// admins create legacy office invites verbatim.
	orgInvite := false
	if se.OrgID != nil {
		if az, aerr := authz.New(r.Context(), s.st, se.UserID, *se.OrgID); aerr == nil && az.Can(authz.PermOrgInvite) {
			orgInvite = true
		}
	}
	if !orgInvite && se.Role != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var req inviteReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	if req.Role == "" {
		req.Role = "member"
	}
	if req.MaxUses == 0 {
		req.MaxUses = 1
	}
	if req.Hours == 0 {
		req.Hours = 24
	}
	if orgInvite {
		if req.Role == "owner" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "the organization owner role cannot be invited"})
			return
		}
		if req.Role == "guest" && req.Email == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "guest invitations require an email"})
			return
		}
		if req.MaxUses < 1 {
			req.MaxUses = 1
		} else if req.MaxUses > 100 {
			req.MaxUses = 100
		}
		if req.Hours > 24*90 {
			req.Hours = 24 * 90
		}
		// hours map to whole ttl days (review F11: hours-as-duration drifted from the documented days semantics)
		ttlDays := (req.Hours + 23) / 24
		if ttlDays < 1 {
			ttlDays = 1
		}
		ttl := time.Duration(ttlDays) * 24 * time.Hour
		raw, _, ierr := s.st.CreateInvitation(r.Context(), *se.OrgID, nil, "org", req.Email, req.Role, int64(req.MaxUses), ttl, "", se.UserID)
		if ierr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": ierr.Error()})
			return
		}
		// office-unbound sessions are the healed SSO population: no *se.OfficeID to deref,
		// and the row belongs to the org, not to whatever office a later bind would pick
		s.auditOrg(r, *se.OrgID, se.UserID, "invite.create", 0, "", "role="+req.Role+" uses="+strconv.Itoa(req.MaxUses)+" ttlDays="+strconv.Itoa(ttlDays))
		writeJSON(w, http.StatusOK, map[string]any{"token": raw, "path": "/?invite=" + raw, "url": s.baseURL(r) + "/?invite=" + raw})
		return
	}
	tok, err := s.st.CreateInvite(r.Context(), *se.OfficeID, req.Role, req.MaxUses, time.Duration(req.Hours)*time.Hour, se.UserID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.log.Info("invite created", "by", se.UserID, "role", req.Role, "uses", req.MaxUses, "hours", req.Hours) // never logs the token
	s.audit(r, se, "invite.create", 0, "", "role="+req.Role+" uses="+strconv.Itoa(req.MaxUses)+" hours="+strconv.Itoa(req.Hours))
	writeJSON(w, http.StatusOK, map[string]any{"token": tok, "path": "/?invite=" + tok})
}

// putMap lets an admin replace the office map. The map is validated and compiled server-side
// (never trusted), persisted, then hot-swapped into the running world.
func (s *Server) putMap(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if !s.officeMapEditGate(w, r) {
		return
	}
	if !s.mapLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 512<<10)
	var m gamemap.Map
	if err := json.NewDecoder(r.Body).Decode(&m); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid map json"})
		return
	}
	cm, err := gamemap.Compile(&m)
	if err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": err.Error()})
		return
	}
	office, err := s.st.OfficeByID(r.Context(), *se.OfficeID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	wd, err := s.worldFor(office)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if err := wd.ReloadMap(r.Context(), cm); err != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	raw, _ := json.Marshal(&m)
	rev, err := s.st.SaveMap(r.Context(), office.ID, string(raw))
	if err != nil {
		s.log.Error("save map", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "map applied but not saved"})
		return
	}
	s.log.Info("map updated", "by", se.UserID, "rev", rev, "props", len(m.Props), "areas", len(m.Areas))
	s.audit(r, se, "map.update", 0, "", "rev="+strconv.FormatInt(rev, 10)+" props="+strconv.Itoa(len(m.Props))+" areas="+strconv.Itoa(len(m.Areas)))
	writeJSON(w, http.StatusOK, map[string]any{"rev": rev})
}

// putProfile lets a member change their own display name and avatar.
func (s *Server) putProfile(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if !s.profLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req joinReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	name := store.CleanName(req.Name)
	if name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name required"})
		return
	}
	av := NormalizeAvatar(req.Avatar)
	if err := s.st.UpdateProfile(r.Context(), se.UserID, name, av); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if se.OfficeID != nil {
		if office, err := s.st.OfficeByID(r.Context(), *se.OfficeID); err == nil {
			if wd, err := s.worldFor(office); err == nil {
				wd.UpdateProfile(r.Context(), uint32(se.UserID), name, av)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": name, "avatar": json.RawMessage(av)})
}

// reconcileMedia periodically removes from the SFU anyone the world does not consider a member of that room.
func (s *Server) reconcileMedia(ctx context.Context) {
	if s.media == nil || !s.media.Enabled() {
		return
	}
	t := time.NewTicker(s.cfg.MediaReconcile)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.mu.Lock()
			ws := make(map[int64]*world.World, len(s.worlds))
			for id, w := range s.worlds {
				ws[id] = w
			}
			s.mu.Unlock()
			for id, w := range ws {
				rctx, cancel := context.WithTimeout(ctx, 8*time.Second)
				n, err := s.media.Reconcile(rctx, w.MediaPrefix()+".", w.MediaMembers)
				cancel()
				if err != nil {
					s.log.Warn("media reconcile", "office", id, "err", err)
				} else if n > 0 {
					s.log.Warn("removed unauthorised SFU participants", "office", id, "count", n)
				}
			}
		}
	}
}
