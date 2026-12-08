# Stabilize & Secure Implementation Plan

> **For agentic workers:** This plan is executed by **four parallel builder agents on strictly disjoint file territories** (T1–T4) followed by main-session integration. Read `AGENTS.md`, `.agents/skills/gauntlet/SKILL.md`, and the spec (link below) before touching anything. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make CI honestly green again (root-caused: the e2e suite overflows the shared per-IP auth rate-limit bucket exactly at the invitation-acceptance step), make rate limiting fair behind a reverse proxy, drain queues on shutdown instead of dropping them, harden the client against dead-ends and render crashes, make the test runner and scenarios tell the truth, and correct the docs' false claims.

**Architecture:** Server-side: `clientIP` becomes trust-aware (opt-in `TILEWORK_TRUSTED_PROXIES`, rightmost-untrusted XFF hop), authenticated `accept`/`switchOrg` move to per-user limiter keys (the existing `joinrequest.go:57` pattern), `World.Run` and the httpapi workers drain on cancel, CSP is derived from config instead of a hardcoded tenant URL. Client-side: a React error boundary around the office UI region (never the Pixi host), a modal Escape stack, texture/input hardening in `WorldView`, and a single bounded 429 retry on invitation acceptance. Tests: the runner fails-and-continues with per-scenario timeouts, scenarios assert real outcomes, and CI gains the gates the local gauntlet already runs.

**Tech Stack:** Go stdlib server (`server/internal/...`), TypeScript/React + PixiJS web client (`web/src/...`), `node:test` unit tests under `web/test/`, the repo's e2e suite (`e2e/run.mjs` + `e2e/scenarios/`), the repo gauntlet (`scripts/gauntlet.sh`), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-09-stabilize-and-secure-design.md` (approved, commit `d0e3a17`). The root-cause evidence lives in `.gauntlet/repro-*1209*` (git-ignored, this host only).

## Scope note

The spec spans four subsystems, but the approved execution shape is deliberately **one gauntlet round**: four parallel builders on disjoint territories, one integrated verification wave, one critic round. Splitting into four sequential plans would quadruple the verification cost, so this plan keeps one file with hard territory boundaries.

## Territory ownership (parallel safety — do not cross)

| Territory | Files you may create/modify | Owner |
| --- | --- | --- |
| T1 | `server/**` (config, httpapi, world, gamemap), `deploy/Caddyfile`, `deploy/README.md`, `web/src/ui/JoinScreen.tsx`, `web/src/ui/invite.ts` (new), `web/test/inviteRetry.test.ts` (new) | builder 1 |
| T2 | `web/src/main.tsx`, `web/src/ui/ErrorBoundary.tsx` (new), `web/src/ui/CrashProbe.tsx` (new), `web/src/ui/Modal.tsx`, `web/src/ui/OfficeScreen.tsx`, `web/src/ui/VideoDock.tsx`, `web/src/ui/Recording.tsx`, `web/src/ui/recordingErrors.ts`, `web/src/game/WorldView.ts`, `web/src/net/socket.ts`, `web/src/i18n.ts`, `web/test/recordingError.test.ts` | builder 2 |
| T3 | `e2e/run.mjs`, `e2e/lib.mjs`, `e2e/scenarios/*.mjs`, `scripts/gauntlet.sh`, `.github/workflows/*.yml` | builder 3 |
| T4 | `docs/privacy-and-security.md`, `docs/faq.md`, `docs/protocol.md`, `docs/status.md`, `docs/roadmap.md`, `README.md`, `docs/decisions/0026-*.md` + `0027-*.md` (new) | builder 4 |

Nobody touches: `web/src/ui/App.tsx`, `web/src/ui/AuthScreen.tsx`, `web/src/session.ts`, `web/src/net/protocol.ts` (no protocol change this cycle), `.env`, any file under another territory. `web/tsconfig.test.json` needs **no** edits: its include list already covers the whole `test/` directory.

## Global constraints

- **Shared checkout, shared tree.** Check `git status` before every edit batch. Four builders edit one working tree simultaneously; if the tree is transiently broken by another territory's mid-edit state (e.g. a `tsc` error in a file you don't own), wait ~60 s and re-run — do not "fix" files outside your territory. **Builders never run `git commit`/`git add`** — the main session stages explicit paths per territory and commits after verification. Never `git add -A`.
- **Host:** Windows, PowerShell. Go/node/pnpm run directly; repo bash scripts (gauntlet) run from Git Bash: `bash scripts/gauntlet.sh`. e2e needs LiveKit on PATH: `$env:Path = "<root>\.run\lk;" + $env:Path` before `node run.mjs`. Full-suite runs take 20–40 min — run them as background commands with multi-hour timeouts, never 30 s.
- **e2e ports:** the suite defaults to `TILEWORK_TEST_PORT=18080`, `LIVEKIT_PORT=7880` (→ 7881/7882). Do not fight the dev stack (5173/8080/7880); if 7880 is busy, run with `LIVEKIT_PORT=17880`. Use throwaway ports (e.g. 18190 + 17990) for one-off red-check runs, and kill only processes you started (by port: `Get-NetTCPConnection -LocalPort <p> | Select OwningProcess`).
- **Own databases only.** Go tests and the e2e runner create their own temp DBs. Never delete shared DB files.
- **English everywhere**; every new user-visible string goes into `web/src/i18n.ts` — never inline (repo language rule).
- **Honesty rules:** evidence logs go to `.gauntlet/` (git-ignored) — record exactly what ran. A check that could not run is written as "not run", never as pass. Measured vs estimated vs not-run stay separated in every note.
- **Red-first:** every behavioral change lands with a check that failed before the change and passes after (temp probe scripts are fine as red evidence as long as the failing output is logged). Vacuous-pass strengthening uses the mutation style given in the tasks.
- **Every commit leaves the tree buildable:** `cd server && go vet ./...` + relevant `go test`, `cd web && pnpm exec tsc --noEmit` (main session enforces at commit time).
- **Gauntlet briefs:** each builder writes `.gauntlet/<territory>-brief.md` (target, baseline `git rev-parse HEAD`, acceptance criteria with observable seams, planned evidence) **before** the first code edit of its territory. Read `.agents/skills/gauntlet/SKILL.md` first.
- The gauntlet's own gates run in the integration phase (Phase I). Builders run their territory's targeted gates only.

---

## Phase 0 — main session prep (before spawning builders)

- [ ] **0.1** Confirm clean tree at the spec commit: `git status --short` (only `.gauntlet/` untracked artifacts allowed), `git log --oneline -1` → `d0e3a17` (or its descendant).
- [ ] **0.2** Confirm no dev stack holds ports 18080/7880 conflicts: `Test-NetConnection 127.0.0.1 -Port 18080` / start nothing. Kill nothing.
- [ ] **0.3** Spawn the four builders (T1–T4) as parallel general agents, each with: this plan path, its territory table row, the spec path, and the instruction to read `AGENTS.md` + `.agents/skills/gauntlet/SKILL.md` first, work tasks top-down, and report evidence-file paths + red/green status per task.

---

## Phase T1 — server reliability & security (builder 1)

### Task 1: Territory brief + config knobs (`TILEWORK_AUTH_RATE`, `TILEWORK_TRUSTED_PROXIES`, `TILEWORK_ALLOW_SPEECH`)

**Files:** create `.gauntlet/t1-brief.md` (never committed); modify `server/internal/config/config.go`; create or extend `server/internal/config/config_test.go` (check which exists).

- [ ] **1.1** Write the territory brief: target = the spec's T1 section; baseline = `git rev-parse HEAD`; acceptance criteria = spec §Acceptance 1, 3, 4; evidence = `.gauntlet/t1-*.log`.

- [ ] **1.2 RED** — write the config tests first (they fail to compile: fields don't exist):

```go
func TestAuthRateMustBePositive(t *testing.T) {
	os.Setenv("TILEWORK_AUTH_RATE", "0")
	defer os.Unsetenv("TILEWORK_AUTH_RATE")
	if _, err := Load(); err == nil {
		t.Fatal("a zero auth rate must be rejected: it would brick every auth endpoint after the burst")
	}
}

func TestTrustedProxiesParsing(t *testing.T) {
	cases := []struct{ in string; want int; fail bool }{
		{"", 0, false},
		{"10.0.0.0/8, 192.168.1.1", 2, false},
		{"172.18.0.0/16", 1, false},
		{"not-an-ip", 0, true},
	}
	for _, c := range cases {
		os.Setenv("TILEWORK_TRUSTED_PROXIES", c.in)
		defer os.Unsetenv("TILEWORK_TRUSTED_PROXIES")
		cfg, err := Load()
		if c.fail {
			if err == nil { t.Fatalf("%q must be rejected", c.in) }
			continue
		}
		if err != nil { t.Fatalf("%q: %v", c.in, err) }
		if len(cfg.TrustedProxies) != c.want { t.Fatalf("%q: got %d nets", c.in, len(cfg.TrustedProxies)) }
	}
}
```

- [ ] **1.3 GREEN** — in `config.go`: add an `envFloat` helper next to `envInt`; add fields to the struct (with the house comment style):

```go
AuthRate       float64       // auth-family requests per second per key (IP, or user for session endpoints); load-test knob
AllowSpeech    bool          // opt-in: adds Chrome's speech endpoint to CSP connect-src (Web Speech API)
TrustedProxies []*net.IPNet  // peers allowed to set X-Forwarded-For for rate-limit keying; empty = ignore XFF entirely
```

In `Load()`'s struct literal: `AuthRate: envFloat("TILEWORK_AUTH_RATE", 0.5)` and `AllowSpeech: env("TILEWORK_ALLOW_SPEECH", "") == "1"`. After the literal, parse proxies and guard the rate (mirror the existing `TILEWORK_FAKE_SFU` guard style):

```go
for _, e := range strings.Split(env("TILEWORK_TRUSTED_PROXIES", ""), ",") {
	if e = strings.TrimSpace(e); e == "" {
		continue
	}
	if _, n, err := net.ParseCIDR(e); err == nil {
		c.TrustedProxies = append(c.TrustedProxies, n)
		continue
	}
	if ip := net.ParseIP(e); ip != nil {
		bits := 32
		if ip.To4() == nil {
			bits = 128
		}
		c.TrustedProxies = append(c.TrustedProxies, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
		continue
	}
	return nil, fmt.Errorf("TILEWORK_TRUSTED_PROXIES: %q is not an IP address or CIDR range", e)
}
if c.AuthRate <= 0 {
	return nil, errors.New("TILEWORK_AUTH_RATE must be a positive number of requests per second")
}
```

Add `net` and `strconv` imports if missing. Verify: `cd server && gofmt -l . && go vet ./... && go test ./internal/config/...` → green. Log to `.gauntlet/t1-config.log`.

### Task 2: Trust-aware `clientIP` + all call sites + deploy wiring note

**Files:** modify `server/internal/httpapi/limiter.go`; create `server/internal/httpapi/limiter_test.go`; every `clientIP(r)` call site (`auth.go` register/login/recover/oauth ×2, `org.go` createOrg + switchOrg, `joinrequest.go` joinInfo, `invitation.go` preview); `deploy/Caddyfile` + `deploy/README.md` (comment-level note only).

- [ ] **2.1 RED** — `limiter_test.go` table test (fails to compile: function doesn't exist):

```go
func TestIPFromRequest(t *testing.T) {
	cidr := func(s string) *net.IPNet { _, n, _ := net.ParseCIDR(s); return n }
	trusted := []*net.IPNet{cidr("10.0.0.0/8")}
	cases := []struct{ name, remote, xff, want string }{
		{"untrusted peer, no XFF", "1.2.3.4:5", "", "1.2.3.4"},
		{"forged XFF from untrusted peer is ignored", "1.2.3.4:5", "9.9.9.9", "1.2.3.4"},
		{"one trusted proxy: rightmost entry is the client", "10.0.0.9:5", "9.9.9.9", "9.9.9.9"},
		{"trusted chain: walk past trusted hops", "10.0.0.9:5", "9.9.9.9, 10.0.0.2", "9.9.9.9"},
		{"all hops trusted: fall back to the peer (fail closed)", "10.0.0.9:5", "10.0.0.2, 10.0.0.3", "10.0.0.9"},
		{"trusted proxy, empty XFF", "10.0.0.9:5", "", "10.0.0.9"},
		{"RemoteAddr without port", "10.0.0.9", "9.9.9.9", "10.0.0.9"},
		{"XFF entry with port", "10.0.0.9:5", "9.9.9.9:443", "9.9.9.9"},
		{"IPv6 peer", "[::1]:5", "", "::1"},
		{"unparseable XFF entry is skipped", "10.0.0.9:5", "garbage", "10.0.0.9"},
		{"no trust configured ignores XFF", "10.0.0.9:5", "9.9.9.9", "10.0.0.9"},
	}
	for _, c := range cases {
		var nets []*net.IPNet
		if !strings.Contains(c.name, "no trust") {
			nets = trusted
		}
		if got := ipFromRequest(c.remote, c.xff, nets); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
}
```

- [ ] **2.2 GREEN** — in `limiter.go`, replace `clientIP` with:

```go
// ipFromRequest resolves the rate-limit key for one request. X-Forwarded-For is honored
// only when the direct peer is a trusted proxy (TILEWORK_TRUSTED_PROXIES): walk
// right-to-left past trusted proxy hops; the first untrusted entry is the client. A
// forged XFF from an untrusted peer is ignored entirely — it must not buy rate budget.
// When every hop is trusted (or the header is absent) the peer address itself is the
// key: fail closed to the proxy, never to a spoofed hop.
func ipFromRequest(remoteAddr, xff string, trusted []*net.IPNet) string {
	peer, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		peer = remoteAddr
	}
	pip := net.ParseIP(peer)
	if pip == nil || !ipInAny(pip, trusted) {
		return peer
	}
	entries := strings.Split(xff, ",")
	for i := len(entries) - 1; i >= 0; i-- {
		e := strings.TrimSpace(entries[i])
		if e == "" {
			continue
		}
		if h, _, err := net.SplitHostPort(e); err == nil {
			e = h
		}
		eip := net.ParseIP(e)
		if eip == nil || ipInAny(eip, trusted) {
			continue
		}
		return e
	}
	return peer
}

func ipInAny(ip net.IP, nets []*net.IPNet) bool {
	for _, n := range nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

func (s *Server) clientIP(r *http.Request) string {
	return ipFromRequest(r.RemoteAddr, r.Header.Get("X-Forwarded-For"), s.cfg.TrustedProxies)
}
```

Delete the old package-level `clientIP`. Replace **every** `clientIP(r)` call with `s.clientIP(r)` (grep to zero leftovers: `grep -rn "clientIP(" server/` must show only the new definitions and `s.clientIP(r)` uses). Add `strings` import. Note: `s.cfg` is already on `Server` (used at `server.go:109`).

- [ ] **2.3** Deploy note: in `deploy/README.md` (self-hosting page) add a short paragraph under the reverse-proxy section: production behind Caddy should set `TILEWORK_TRUSTED_PROXIES` to the proxy's Docker network range (e.g. `172.18.0.0/16`), **only listing proxies you control** — otherwise every visitor shares one rate-limit bucket. Add the matching env line (commented, with the warning) to `deploy/docker-compose.production.yml` if that file carries an env block — read it first; comment-only changes. In `deploy/Caddyfile`, add a one-line comment pointing at the env var.

- [ ] Verify: `cd server && gofmt -l . && go vet ./... && go test -race ./internal/httpapi/...` → green (existing tests still pass: default config = old behavior). Log `.gauntlet/t1-clientip.log`.

### Task 3: Per-user budget for `acceptInvitation` and `switchOrg`

**Files:** modify `server/internal/httpapi/invitation.go` (accept), `server/internal/httpapi/org.go` (switchOrg); create `server/internal/httpapi/ratelimit_test.go`.

- [ ] **3.1 RED** — read `admin_test.go`'s `newRig`/`newRigMedia` first to learn how the rig registers users and whether rig setup itself consumes authLim tokens over HTTP (adjust the flood count below if it does). Then write `TestAcceptInvitationPerUserBudgetBehindOneIP`:

```go
func TestAcceptInvitationPerUserBudgetBehindOneIP(t *testing.T) {
	r := newRig(t, nil)
	// two registered sessions sharing one RemoteAddr (httptest requests all come from 127.0.0.1)
	u1 := registerUser(r, "one@example.com")   // helper: mirror how auth_test.go registers
	u2 := registerUser(r, "two@example.com")
	// user 1 exhausts their own accept budget with garbage tokens (each 404s AFTER consuming a token)
	for i := 0; i < 12; i++ {
		postJSON(r, "/api/invitations/garbage-token/accept", u1) // helper: POST with the session cookie
	}
	// the 12th must have been 429: user 1's own bucket is spent
	// user 2 still has their own budget: NOT 429 (404 for the garbage token is fine)
	// unauthenticated hammering stays IP-limited: a cookie-less flood hits 429 within ~15 requests
}
```

Build the helpers from the rig's existing patterns; the concrete assertions: (a) some request in user 1's 12 got status 429; (b) user 2's request status != 429; (c) the cookie-less loop hits a 429 within 15 requests. Against current code, (b) fails — both users share the IP bucket → **red**. Run and log `.gauntlet/t1-peruser-red.log`.

- [ ] **3.2 GREEN** — restructure `acceptInvitation` (invitation.go:415) to the `joinrequest.go:57` pattern; keep the IP guard only for the unauthenticated path:

```go
func (s *Server) acceptInvitation(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		// requests without a valid session keep the shared IP guard (flood damping);
		// signed-in users get their own budget below instead of sharing this bucket.
		if !s.authLim.Allow(s.clientIP(r)) {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
			return
		}
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	// per-user key, the joinrequest.go:57 pattern: behind one reverse proxy or one test
	// IP, each account has its own acceptance budget. Keys never collide with clientIP
	// keys: those are dotted addresses, these are bare integers.
	if !s.authLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	// ... token := r.PathValue("token") and the rest unchanged
```

Apply the identical restructure to `switchOrg` (org.go:247) — session first, IP guard on the 401 path only, then the user-keyed guard before the org resolution. Ensure `strconv` is imported where needed. Re-run the test → green. Log `.gauntlet/t1-peruser-green.log`.

- [ ] **3.3** Add the twin test for `switchOrg` (same shape, hitting `/api/orgs/{slug}/switch` or the actual route — check `server.go` routes) with the same three assertions. Red is proven by the same shared-bucket logic; if the route makes exact red/green pairing awkward, keep the accept test as the red/green pair and cover switch with the post-change assertion only — say so in the log.

### Task 4: `authLim` rate from config

**Files:** modify `server/internal/httpapi/server.go` (~line 95).

- [ ] Change `s.authLim = newLimiter(0.5, 10)` to `s.authLim = newLimiter(s.cfg.AuthRate, 10)` with the comment: `// burst stays fixed; the refill rate is TILEWORK_AUTH_RATE (default 0.5/s) — load-test knob, not production tuning`.
- [ ] Verify: `cd server && go vet ./... && go test -race ./internal/httpapi/...` (defaults unchanged, so all existing tests must stay green; the e2e harness raising the rate is T3's `run.mjs` change, cross-referenced in Task 14).

### Task 5: Client side of the 429 — `invite.ts` retry + i18n

**Files:** create `web/src/ui/invite.ts`, `web/test/inviteRetry.test.ts`; modify `web/src/ui/JoinScreen.tsx`.

- [ ] **5.1 RED** — `web/test/inviteRetry.test.ts` (fails: module doesn't exist):

```ts
// Invitation acceptance retry: one bounded 429 retry. Run: node --test "web/test/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptInvite } from "../src/ui/invite.ts";

const res = (status, body = {}) => ({ ok: status < 400, status, json: async () => body });
const sleeper = () => Promise.resolve();

test("a 429 retries exactly once after 2.5 s and succeeds", async () => {
	const calls = [];
	const r = await acceptInvite("tok", async (url, init) => { calls.push([url, init]); return calls.length === 1 ? res(429, { error: "rate limited" }) : res(200, {}); }, sleeper);
	assert.equal(r.ok, true);
	assert.equal(calls.length, 2);
});
test("a second 429 gives up: exactly two calls, status reported", async () => {
	const calls = [];
	const r = await acceptInvite("tok", async () => { calls.push(1); return res(429, { error: "rate limited" }); }, sleeper);
	assert.equal(r.ok, false); assert.equal(r.status, 429); assert.equal(calls.length, 2);
});
test("non-429 failures are never retried", async () => {
	const calls = [];
	const r = await acceptInvite("tok", async () => { calls.push(1); return res(500, { error: "internal" }); }, sleeper);
	assert.equal(r.ok, false); assert.equal(r.status, 500); assert.equal(calls.length, 1);
});
test("a network failure (null response) is reported, not retried", async () => {
	const r = await acceptInvite("tok", async () => null, sleeper);
	assert.equal(r.ok, false); assert.equal(r.status, 0);
});
```

- [ ] **5.2 GREEN** — `web/src/ui/invite.ts`:

```ts
export type AcceptResult = { ok: boolean; status: number; error?: string };

/** POST the invitation acceptance. A 429 retries exactly once after 2.5 s (the default
 *  auth bucket refills one token per 2 s); every other failure returns as-is so the
 *  caller decides between the sign-in redirect and the error message. */
export async function acceptInvite(
	token: string,
	fetchImpl: typeof fetch = fetch,
	sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<AcceptResult> {
	const attempt = async () => fetchImpl("/api/invitations/" + token + "/accept", { method: "POST" }).catch(() => null);
	let r = await attempt();
	if (r && r.status === 429) {
		await sleep(2500);
		r = await attempt();
	}
	if (!r) return { ok: false, status: 0 };
	const j = (await r.json().catch(() => ({}))) as { error?: string };
	return { ok: r.ok, status: r.status, error: j.error };
}
```

- [ ] **5.3** `JoinScreen.tsx` — `accept()` (lines 27–45) becomes:

```ts
const accept = async () => {
	if (accepting) return;
	setAccepting(true);
	const r = await acceptInvite(inviteToken);
	if (!r.ok) {
		if (r.status === 401) {
			// not signed in: the account screen keeps the token in the URL
			location.href = "/?invite=" + inviteToken + "&auth=1";
			return;
		}
		const key: Record<string, Key> = { "rate limited": "auth.error.rate" };
		setInviteErr(t(key[r.error ?? ""] ?? "on.error"));
		setAccepting(false);
		return;
	}
	history.replaceState(null, "", "/");
	window.dispatchEvent(new PopStateEvent("popstate"));
	await refreshMe();
};
```

Import `acceptInvite` from `./invite`. In the preview effect (lines 16–26), extend the error mapping so a 429 shows the rate message instead of "invalid": `j.error === "rate limited" ? t("auth.error.rate") : …` (keep the existing revoked/exhausted/expired/invalid chain). No new i18n keys — `auth.error.rate` already exists (`i18n.ts:420`).

- [ ] Verify: `node --test "web/test/*.test.ts"` and `cd web && pnpm exec tsc --noEmit && pnpm exec tsc -p tsconfig.test.json --noEmit` → green. Log `.gauntlet/t1-invite.log`.

### Task 6: Graceful-shutdown drain (world + workers)

**Files:** modify `server/internal/world/world.go` (Run), `server/internal/httpapi/server.go` (savePositions); extend `server/internal/world/world_test.go`, create `server/internal/httpapi/drain_test.go`.

- [ ] **6.1 RED** — world test: wire `OnLeave`, run `Run` in a goroutine, cancel, assert both players report leaving (currently `ctx.Done` only flushes boards → the channel stays empty → **red**). Adapt to the harness helpers (`h.add`, drain patterns from `world_test.go` / `presence_test.go`):

```go
func TestRunCancelRemovesEveryPlayer(t *testing.T) {
	h := newHarness(t)
	left := make(chan uint32, 4)
	h.w.OnLeave = func(officeID int64, userID uint32, x, y float64) { left <- userID }
	h.add(1, "member", sx, sy)
	h.add(2, "member", 3*16, 3*16)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { h.w.Run(ctx); close(done) }()
	time.Sleep(50 * time.Millisecond) // let the world process the joins
	cancel()
	<-done
	if len(left) != 2 {
		t.Fatalf("ctx cancel must remove every player through removePlayer (OnLeave fires); got %d", len(left))
	}
}
```

- [ ] **6.2 GREEN** — world.go `Run` (lines 196–221), the Done branch:

```go
case <-ctx.Done():
	w.flushBoards(true)
	// shutdown drain: every player leaves through the regular removePlayer path so
	// OnLeave (last position save) and every leave-side effect run once. Iterate a
	// copy: removePlayer mutates w.list.
	gone := make([]*Player, len(w.list))
	copy(gone, w.list)
	for _, p := range gone {
		w.removePlayer(p)
	}
	return
```

- [ ] **6.3 RED** — httpapi: create `drain_test.go` — build a minimal `Server` value sharing the rig's store, pre-fill its queues, start `savePositions` with an **already-cancelled** context, poll the store for the rows (they never land today → **red**):

```go
func TestDrainQueuesPersistsQueuedRows(t *testing.T) {
	r := newRig(t, nil)
	s := &Server{st: r.srv.st, log: r.srv.log,
		boardQ: make(chan boardSave, 8), auditQ: make(chan actionSave, 8),
		chatQ: make(chan chatSave, 8), posQ: make(chan posSave, 8)} // recEndQ nil: never selected
	s.chatQ <- chatSave{office: 1, user: 1, text: "x", ts: 1}      // field names: check the chan type in server.go
	s.auditQ <- actionSave{org: 1, actor: 1, action: "test.drill"}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan struct{})
	go func() { s.savePositions(ctx); close(done) }()
	<-done
	// assert both rows are readable from the store within a short poll (2 s);
	// find the read APIs by grepping the store package (chat history + audit log)
}
```

Match the real struct field names/types of `boardSave`/`actionSave`/`chatSave`/`posSave` (grep `server.go` for the channel declarations). Use whatever read-back the store exposes; if chat history is only readable per-office via an HTTP route, read via `r.ts` HTTP instead.

- [ ] **6.4 GREEN** — `server.go`: extract the five per-queue bodies from `savePositions` (lines 118–143) into small methods (`saveBoardRow`, `saveAuditRow`, `saveChatRow`, `savePositionRow`, and `finishEndedRecording` already exists) so the loop and the drain share them, then:

```go
// drainQueues persists everything already queued at shutdown under a fresh bounded
// context (the server context is dead by then). Producers stop before it runs; the one
// row in flight when cancel hit is lost — a bounded, documented loss.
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
```

The `ctx.Done` branch of `savePositions` becomes `case <-ctx.Done(): s.drainQueues(5 * time.Second); return`. Queues stay bounded (invariant 4) — no channel or buffer changes.

- [ ] Verify: `cd server && gofmt -l . && go vet ./... && go test -race -count=1 ./internal/world/... ./internal/httpapi/...` → green. Log both red and green outputs to `.gauntlet/t1-drain.log`.

### Task 7: CSP derived from config

**Files:** modify `server/internal/httpapi/server.go` (secureHeaders); extend `server/internal/httpapi/headers_test.go`.

- [ ] **7.1 RED** — extend `headers_test.go`: `TestCSPFromConfig` with three rigs (read `newRig`'s mutate hook to set `LiveKitURL` / `AllowSpeech`):

  1. `LiveKitURL: "wss://media.example.com"` — CSP's `connect-src` contains `'self'`, `wss://media.example.com`, `ws://media.example.com`; **no** `tilepixel` string; splitting the directive value on spaces yields **no** bare `ws:` or `wss:` token; `img-src` contains `https:`; `frame-src` contains `https:`.
  2. Same rig **plus** `AllowSpeech: true` — `connect-src` contains `https://www.google.com/speech-api/`; rig 1 must **not** contain it.
  3. `LiveKitURL: ""` — `connect-src` is exactly `'self'` (plus nothing).

  Update the existing `TestSecurityHeaders` assertion `strings.Contains(got, "connect-src 'self' ws: wss:")` → assert the tokens parsed from `connect-src` include `'self'` and exclude bare `ws:`/`wss:` (the scheme wildcards and the hardcoded tenant URL are deleted). Run → red against the const string. Log `.gauntlet/t1-csp-red.log`.

- [ ] **7.2 GREEN** — replace the `const csp` (server.go:418–424) with a per-server computed value:

```go
func (s *Server) csp() string {
	connect := "'self'"
	if h := mediaHost(s.cfg.LiveKitURL); h != "" {
		// the configured SFU host in both schemes: the client is handed the URL verbatim,
		// and some deployments rewrite the scheme at the proxy
		connect += " ws://" + h + " wss://" + h
	}
	if s.cfg.AllowSpeech {
		// opt-in (TILEWORK_ALLOW_SPEECH): Chrome's built-in Web Speech recognition.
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
```

Compute once in `secureHeaders` (`csp := s.csp()` before the handler closure) and keep the rest of the header set unchanged. `img-src https:` / `frame-src https:` enable the documented embedded-sites/images workspace objects; the sandbox (no `allow-same-origin`) and the ObjectDialog click-gate remain the isolation control — the trade-off is recorded in ADR 0027 (T4). Keep the existing comment about `'unsafe-inline'` styles. Verify all three rigs green + `go test -race ./internal/httpapi/...`. Log `.gauntlet/t1-csp-green.log`.

### Task 8: Invisibility leaks + small dead-code tail

**Files:** modify `server/internal/world/world.go` (doChat "d" case ~887, evPresence ~488, resetOcc ~1163 if dead), `server/internal/httpapi/workspace.go` (dup call ~569), `server/internal/httpapi/server.go` (errBadOrigin sentinel if dead); extend `server/internal/world/presence_test.go` (or a new `invisible_test.go`).

- [ ] **8.1 RED** — world tests: (a) `TestDirectMessageToInvisibleIsSilent`: user A set `StatusInvisible` (post `evStatus`), user B sends a `evChat` with `to: A` and `t: "d"` — assert **neither** player's frames contain the `"t":"d"` frame (today both receive it → red); (b) `TestPresenceListExcludesInvisible`: after A goes invisible, an `evPresence` query returns no entry for A, and every remaining entry's status came through `publicStatus` (read how `world/presence_test.go` drives status/presence events and mirror it).
- [ ] **8.2 GREEN** — world.go changes:

```go
case "d":
	q := w.players[to]
	if q == nil || q == p || q.Status == StatusInvisible {
		return // an invisible target is indistinguishable from a missing one: no delivery oracle
	}
```

`evPresence` (lines 488–493): skip invisible players and map status through the helper:

```go
case evPresence:
	out := make([]PresenceEntry, 0, len(w.list))
	for _, p := range w.list {
		if p.Status == StatusInvisible {
			continue // the presence directory is an online list; invisible players are not in it
		}
		out = append(out, PresenceEntry{ID: p.ID, Name: p.Name, Status: publicStatus(p)})
	}
	e.pres <- out
	return
```

- [ ] **8.3** Dead code: grep before deleting. `grep -rn "resetOcc" server/` — if zero call sites, delete it (world.go ~1163–1172); if it has callers (the `reload_occ_test.go` / `roomgrant_reload_test.go` names suggest map-reload flows may use it), **keep it and record the finding** in the log (the audit's "dead code" claim was wrong). Same discipline for `errBadOrigin` in `server.go` (~667): delete only at zero references. In `workspace.go` (~569–570): read the surrounding function; if two adjacent identical `reloadWorkspaceMap(...)` calls, remove one; run `go test ./internal/httpapi/...` (the reload tests must stay green — that is the guard).
- [ ] Verify: `cd server && gofmt -l . && go vet ./... && go test -race -count=1 ./...` → green. Log `.gauntlet/t1-tail.log`.

---

## Phase T2 — client resilience (builder 2)

### Task 9: React error boundary + e2e crash probe

**Files:** create `web/src/ui/ErrorBoundary.tsx`, `web/src/ui/CrashProbe.tsx`; modify `web/src/ui/OfficeScreen.tsx`, `web/src/i18n.ts`.

- [ ] **9.1** i18n keys (place near the `auth.error.*` block): `"err.boundary": "Something went wrong in this panel. The office itself is still running."`, `"err.dismiss": "Close the panel"`, `"err.reload": "Reload the page"`.
- [ ] **9.2** `ErrorBoundary.tsx` (~40 lines, class — React has no hook for this):

```tsx
import { Component, type ReactNode } from "react";
import { t } from "../i18n";

/** Catches render errors in the React UI region only. The Pixi canvas host is a DOM
 *  sibling outside this boundary (invariant 7: animation stays out of React), so a
 *  dialog crash can never unmount the running world. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { err: Error | null }> {
	state = { err: null as Error | null };
	static getDerivedStateFromError(err: Error) { return { err }; }
	componentDidCatch(err: Error) { console.error("ui region crashed:", err); }
	render() {
		if (!this.state.err) return this.props.children;
		return (
			<div className="error-boundary" role="alert">
				<p>{t("err.boundary")}</p>
				<p>
					<button className="btn" onClick={() => this.setState({ err: null })}>{t("err.dismiss")}</button>{" "}
					<button className="btn primary" onClick={() => location.reload()}>{t("err.reload")}</button>
				</p>
			</div>
		);
	}
}
```

- [ ] **9.3** `CrashProbe.tsx` — the e2e seam (same spirit as `window.__tilework`):

```tsx
import { useEffect, useState } from "react";

/** e2e-only seam: with ?crash=1 in the URL, this component throws inside the React UI
 *  region ~600 ms after mount (after the office is live), proving the error boundary
 *  keeps the world running. Never active in normal use. */
export function CrashProbe() {
	const [boom, setBoom] = useState(false);
	useEffect(() => { const id = window.setTimeout(() => setBoom(true), 600); return () => window.clearTimeout(id); }, []);
	if (boom) throw new Error("e2e crash probe");
	return null;
}
```

- [ ] **9.4** `OfficeScreen.tsx`: read the whole file first. Wrap **only the React-UI children** (dialogs, panels — everything rendered besides the `<div ref={host}>` that Pixi owns) in `<ErrorBoundary>`, and render `<CrashProbe />` inside the same region when `new URLSearchParams(location.search).get("crash") === "1"`. **Hard constraint:** nothing may ever be mounted between React and the host div; the boundary must be a sibling wrapper around the UI region, never around the host div.
- [ ] **9.5 RED→GREEN probe** (temp script in `C:\Users\USER\AppData\Local\Temp\opencode\t2\`, never committed): build the client (`cd web && pnpm exec vite build` — or wait for a `node run.mjs`-driven build), then with puppeteer from `e2e/node_modules` + a locally started server (own DB, own port, `TILEWORK_STATIC_DIR=web/dist`), open `/?crash=1` after joining:
  - **RED (before 9.2–9.4):** with only CrashProbe added (no boundary yet) the whole React tree unmounts — capture the white screen / `pageerror` as `.gauntlet/t2-boundary-red.log`.
  - **GREEN (after):** `.error-boundary` visible; a `canvas` element still exists; `window.__tilework.view` still defined and the ticker advancing (compare `view.app.ticker.FPS` > 0 sampled twice); the "Close the panel" button clears the boundary and the office UI returns. Log `.gauntlet/t2-boundary-green.log`.
- [ ] Verify: `cd web && pnpm exec tsc --noEmit` + `node --test "web/test/*.test.ts"` + `node scripts/lint-web.mjs` → green.

### Task 10: Modal Escape stack + meeting-view yield

**Files:** modify `web/src/ui/Modal.tsx`, `web/src/ui/VideoDock.tsx`.

- [ ] **10.1** `Modal.tsx` — module-level stack; only the topmost modal handles Escape:

```tsx
// Dialog stack: only the topmost modal may close on Escape. A modal registered later
// than another window-level Escape listener (the meeting view) also stops the event
// from reaching listeners registered before it on the same target.
const stack: symbol[] = [];
```

In the component: `const token = useRef(Symbol());` — on mount push (`stack.push(token.current)`), on unmount remove it; the existing keydown handler becomes `if (e.key === "Escape" && stack[stack.length - 1] === token.current) { e.stopImmediatePropagation(); close.current(); }` (keep the existing focus-trap behavior; the `tilework:modal-open` event stays).
- [ ] **10.2** `VideoDock.tsx:187`: the meeting's own Escape handler yields to any open dialog: `const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !recDialog && !document.querySelector(".scrim")) onClose(); };` — `.scrim` is the Modal overlay class (same selector OfficeScreen:57 already trusts). VideoDock:113's focus-clear handler stays (focus mode is not a modal).
- [ ] **10.3 RED→GREEN probe** (temp puppeteer script, log to `.gauntlet/t2-escape-*.log`): join two users, open the meeting view through its real control, open the recordings dialog over it, press Escape once. **RED (before):** the meeting closes too (both handlers fire). **GREEN (after):** only the dialog closes; a second Escape (dialog gone) then closes the meeting. Also probe a real stacked pair if one is reachable in the UI (e.g. a sidebar modal over the meeting's dialog): only the topmost closes. If no real stacked pair is reachable, record that finding honestly in the log — the stack still protects against future pairs, and the dialog-over-meeting case is the real, fixed bug.
- [ ] Verify: tsc + web unit tests + lint-web green.

### Task 11: WorldView map-texture teardown on destroy

**Files:** modify `web/src/game/WorldView.ts`.

- [ ] `destroy()` (line 250) gains the same teardown `setMap` (line 388) already does:

```ts
destroy() {
	this.destroyed = true;
	this.cleanup.forEach((f) => f());
	this.mapSprite?.destroy({ texture: true, textureSource: true }); // do not leak the baked map (~24 MB per office visit)
	this.app?.destroy(true, { children: true });
}
```

- [ ] **Measurement (honesty rule):** temp puppeteer probe with Chrome's `Performance.getMetrics` (CDP) or `performance.memory.usedJSHeapSize` sampled before/after entering and leaving the office 5×: if the numbers show a stable-vs-growing delta, record them in `.gauntlet/t2-texture.log` as **measured**; if the metric does not move (texture memory lives outside the JS heap), record **not measured (metric insensitive); fix mirrors setMap's proven teardown** — that exact wording goes into the log for the status record. No fake numbers.

### Task 12: Meeting input lock (movement + interact)

**Files:** modify `web/src/game/WorldView.ts`.

- [ ] Read `WorldView.key` (lines 266–300) fully. There is an existing guard comment ("Modal controls and the editor own their keyboard interests"). Add the meeting view to it: while `document.querySelector(".meeting")` exists, the movement keys (W/A/S/D + arrows) and the interact key (`X`) return early — **emotes and hand-raise stay allowed** (deliberate social signals; spec decision). If the guard structure makes a blanket return awkward, gate only the specific branches that set direction and trigger interact.
- [ ] **RED→GREEN probe** (log `.gauntlet/t2-lock-*.log`): two users, meeting open through its real control; `page.keyboard.down("KeyW")` held 500 ms — **RED (before):** the local player's position changes (read via the `window.__tilework` debug surface — check which of `view.me`/`state.me` exposes it); **GREEN (after):** unchanged, and pressing `X` opens no interact dialog while `.meeting` is mounted; after closing the meeting, movement works again.
- [ ] Verify: tsc + lint-web green.

### Task 13: Recording dialog + socket parse hardening

**Files:** modify `web/src/ui/recordingErrors.ts`, `web/src/ui/Recording.tsx`, `web/src/net/socket.ts`; extend `web/test/recordingError.test.ts`.

- [ ] **13.1 RED** — extend `web/test/recordingError.test.ts`:

```ts
import { recStatusKey } from "../src/ui/recordingErrors.ts";

test("unknown status keys and prototype names fall back, never leak through", () => {
	for (const bad of ["constructor", "__proto__", "toString", "running-but-new"]) {
		assert.equal(recStatusKey(bad), "rec.status.ended", `status: ${bad}`);
	}
	assert.equal(recStatusKey("running"), "rec.status.running");
});
```

(Fails: `recStatusKey` isn't exported from `recordingErrors.ts` yet — and note in the log that against the **old** implementation `"constructor" in recStatuses` is `true` in JS, which is exactly the bug this closes.)

- [ ] **13.2 GREEN** — move `recStatusKey` into `recordingErrors.ts` with `Object.hasOwn`:

```ts
const REC_STATUSES = { "rec.status.running": true, "rec.status.completed": true, "rec.status.failed": true, "rec.status.ended": true } as const;

/** Maps a recording status to its label key; own keys only — `in` would also resolve
 *  prototype names ("constructor") to inherited members. */
export function recStatusKey(status: string): Key {
	return Object.hasOwn(REC_STATUSES, status) ? (status as Key) : "rec.status.ended";
}
```

`Recording.tsx` imports it (delete the local copy). Also route the raw error string at Recording.tsx:162 through the existing whitelist: `{r.status === "failed" && r.error && <span className="rec-error" role="alert">{t(recordingErrorKey({ error: r.error }) ?? "rec.actionFailed")}</span>}` — a server error string is never rendered raw.
- [ ] **13.3** `socket.ts` (line 34): guard the parse — a malformed frame counts a fault and closes the socket (the existing reconnect path handles reopening), instead of throwing inside `onmessage`:

```ts
ws.onmessage = (e) => {
	let m: ServerMsg;
	try { m = JSON.parse(e.data) as ServerMsg; } catch { this.faults++; this.ws?.close(1002, "protocol"); return; }
	this.onMsg(m);
};
```

Add `faults = 0` as a public counter field. Verification for 13.3 is typecheck + the existing e2e scenarios staying green (proportional: the guard is 4 lines; no unit harness for a live WebSocket exists — record that in the log, do not fake one).
- [ ] Verify: `node --test "web/test/*.test.ts"` + tsc + tsc-tests + lint-web → green. Log `.gauntlet/t2-recording.log`.

---

## Phase T3 — test truthfulness, runner & CI (builder 3)

### Task 14: Runner hardening + harness auth rate

**Files:** modify `e2e/run.mjs`, `e2e/lib.mjs`.

- [ ] **14.1** `lib.mjs` `waitFor` (lines 45–54): capture the last error and support a `diag` callback:

```js
export async function waitFor(fn, { timeout = 15000, every = 100, what = "condition", diag = null } = {}) {
	const t0 = Date.now();
	let lastErr = null;
	for (;;) {
		let v;
		try { v = await fn(); } catch (e) { lastErr = e; }
		if (v) return v;
		if (Date.now() - t0 > timeout) {
			let extra = lastErr ? ` (last error: ${String(lastErr?.message ?? lastErr).slice(0, 120)})` : "";
			if (diag) { try { const d = await diag(); if (d) extra += ` — page: ${String(d).slice(0, 200)}`; } catch { /* diagnostics must never mask the timeout */ } }
			throw new Error("timeout waiting for " + what + extra);
		}
		await sleep(every);
	}
}
```

- [ ] **14.2** `run.mjs`: per-scenario isolation + timeout (the scenario loop, lines 95–114, becomes):

```js
const SCENARIO_TIMEOUT = Number(process.env.TILEWORK_SCENARIO_TIMEOUT ?? 300000);
const withTimeout = (p, name) => {
	let timer;
	const timedOut = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error(`scenario ${name} exceeded ${Math.round(SCENARIO_TIMEOUT / 1000)}s (TILEWORK_SCENARIO_TIMEOUT is ms)`)), SCENARIO_TIMEOUT);
		timer.unref?.();
	});
	return Promise.race([p, timedOut]).finally(() => clearTimeout(timer));
};
let ok = true;
const failed = [];
try {
	// Bootstrap the office admin (the first member of an office becomes admin).
	const r = await fetch(process.env.TILEWORK_API + "/api/join", { ... }); // unchanged
	ctx.adminCookie = ...; ctx.adminId = ...; // unchanged
} catch (e) {
	console.error("bootstrap failed — no scenario can run:", e);
	ok = false;
}
for (const name of wanted) {
	console.log(`\n== ${name} ==`);
	const t0 = Date.now();
	try {
		const mod = await import(`./scenarios/${name}.mjs`);
		const passed = await withTimeout(mod.run(ctx), name);
		if (!passed) failed.push(name);
		ok = ok && passed;
	} catch (e) {
		console.error(`scenario ${name} threw:`, e);
		failed.push(`${name} (threw: ${String(e?.message ?? e).slice(0, 160)})`);
		ok = false;
	}
	console.log(`   ${name}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
if (failed.length) console.log("\nFAILED SCENARIOS:\n  " + failed.join("\n  "));
```

(The `finally` block, the final `ALL SCENARIOS PASSED` line and `process.exit(ok ? 0 : 1)` stay unchanged.) Add next to the `# server logs:` line: `console.log("# livekit log:", path.join(dir, "livekit.log"));`
- [ ] **14.3** Harness auth rate — in `startServer`'s env block (line 64–67), add:

```js
TILEWORK_AUTH_RATE: "5000", // journey tests, not limiter enforcement: 33 scenarios hammer auth from one IP
	// (exactly why TILEWORK_JOIN_RATE exists). Limiter semantics are unit/handler-tested.
```

- [ ] **14.4 RED→GREEN** — create a **temporary, never-committed** `e2e/scenarios/zz-hang-probe.mjs` (`export async function run() { await new Promise(() => {}); }`). Run with throwaway ports and a short timeout: `$env:TILEWORK_TEST_PORT="18190"; $env:LIVEKIT_PORT="17990"; $env:TILEWORK_SCENARIO_TIMEOUT="5000"; $env:SKIP_BUILD="1"; node run.mjs zz-hang-probe`.
  - **RED (before 14.2):** the run hangs forever — prove it with a 45 s shell timeout that kills it (log the kill). Clean up any orphaned children on ports 18190/17990 (only yours).
  - **GREEN (after):** the probe fails its own gate at 5 s, the run exits 1 quickly, and the summary names `zz-hang-probe (threw: scenario zz-hang-probe exceeded 5s…)`. Then **delete the probe file** (`git status` must not show it). Log `.gauntlet/t3-runner-red.log` / `.t3-runner-green.log`.

### Task 15: `invitation-navigation` truthfulness + the 429 red

**Files:** modify `e2e/scenarios/invitation-navigation.mjs`.

- [ ] **15.1** Self-diagnosing waits (lines 98–101): both `waitFor` calls get `diag` callbacks returning the banner/error text from the page:

```js
const pageState = (page) => () => page.evaluate(() =>
	document.querySelector("p.error")?.textContent ? "error: " + document.querySelector("p.error").textContent
	: document.querySelector(".invite-banner")?.textContent ?? document.body.innerText.slice(0, 120));
await waitFor(() => p1.evaluate(() => document.querySelector(".org-page") !== null || document.querySelector(".invite-banner button") !== null),
	{ timeout: 20000, what: "post-registration destination", diag: pageState(p1) });
const clicked = await p1.evaluate(() => { const b = document.querySelector(".invite-banner button.primary"); b?.click(); return !!b; });
if (clicked) {
	await waitFor(() => p1.evaluate(() => document.querySelector(".org-page") !== null),
		{ timeout: 20000, what: "acceptance lands in the organization", diag: pageState(p1) });
} else {
	check("the banner offers acceptance after registration (or acceptance already applied)", false, "no org page and no accept button");
}
```

(The `/api/me` membership assertion at lines 102–103 stays — it is the real outcome.)
- [ ] **15.2 The 429 red, deterministic:** with the harness still at the **default** auth rate (override the Task 14.3 value for this one run: `$env:TILEWORK_AUTH_RATE="0.01"` — env vars set outside `run.mjs` do NOT win over `startServer`'s env block, so run this red **before** 14.3 lands, or temporarily blank the line), run `node run.mjs invitation-navigation` (own ports): the accept 429s, and the improved failure message must now contain the rate-limit evidence from the page state — versus the old bare "timeout waiting for acceptance lands in the organization". Log both shapes to `.gauntlet/t3-invnav-red.log`. This is the scenario-level proof of the root cause; the DB/probe evidence is already in `.gauntlet/repro-*1209*`.
- [ ] **15.3** After T1 lands (integration phase will confirm): the same scenario at default rate passes via the per-user budget + retry, and the suite at 5000 is robustly green. Not your verification to make now — note it as "pending integration" in the log.

### Task 16: `security.mjs` verdicts that cannot pass vacuously

**Files:** modify `e2e/scenarios/security.mjs`.

- [ ] **16.1** Read the whole scenario. For each tampered/expired-token attack: classify the outcome — (a) **SFU authorization rejection** (the expected verdict; pass), (b) **transport flake** (retry within a bounded budget, ≤2 retries; if still flaky, the check **fails** with detail `unmeasured: transport flake` — never passes), (c) **no verdict** (fail). Add the built-in mutation guard: an **untampered** token attack must *successfully connect* first — if even the valid token cannot connect, the transport is broken and every tamper verdict is reported as unmeasured-failure (this is what makes vacuous passes impossible).
- [ ] **16.2** Verify the strengthened checks are non-vacuous by mutation: temporarily flip one tamper check to feed the untampered token where rejection is asserted — the check must FAIL (log it), then restore. Log `.gauntlet/t3-security.log`. The suite run of `security` at default settings stays green after restore (own ports).

### Task 17: `access.mjs` Windows binary + spawn guards

**Files:** modify `e2e/run.mjs` (expose `exe` on `ctx`), `e2e/scenarios/access.mjs`.

- [ ] **17.1** `run.mjs` line 62: add `exe,` to the `ctx` object literal.
- [ ] **17.2 RED** — on this Windows host, run `node run.mjs auth access layout` (own ports, `SKIP_BUILD=1` after one build): `access` throws `TypeError` on `prodJoin.stdout.startsWith` (spawn of `bin/tilework` — which does not exist; the built binary is `bin/tilework-e2e.exe`), the run aborts and `layout` never runs. Log `.gauntlet/t3-access-red.log`.
- [ ] **17.3 GREEN** — `access.mjs`: `const bin = ctx.exe ?? path.join(root, "bin/tilework");` and guard every `spawnSync` result: `check("production refuses to start: " + what, r.status === 2 && !r.error, "exit " + r.status + (r.error ? " spawn: " + r.error.code : ""));` and for the CLI invite check: `check("CLI can mint a bootstrap invite (-invite)", prodJoin.status === 0 && typeof prodJoin.stdout === "string" && prodJoin.stdout.startsWith("/?invite="), String(prodJoin.stderr ?? prodJoin.error ?? "").trim().slice(0, 80));` Apply the same `typeof … === "string"` guard to the backup check at line 60. Re-run the same three scenarios: all three run to completion, `access` passes, exit code reflects only real check results. Log `.gauntlet/t3-access-green.log`.

### Task 18: `meeting-layer` phone-width + lasting interaction checks

**Files:** modify `e2e/scenarios/meeting-layer.mjs`, `e2e/scenarios/resilience.mjs`.

- [ ] **18.1** Phone-width step (line ~548): remove the `|| s.dockCount === 0` escape hatch. If no meeting container is mounted at phone width, the check **fails** with detail naming what was (not) found; assert on whichever container the page actually mounted (`dockBox`/`meetingBox` region inside the office region, `hOver <= 1`).
- [ ] **18.2** Meeting input lock check (red until T2 Task 12 lands — that red is the point; log it): with the meeting open via its real controls, `page.keyboard.down("KeyW")` + 500 ms → the local player position (via `window.__tilework`) is unchanged; `X` opens nothing. This check is expected red now, green at integration — record both facts in `.gauntlet/t3-lock-red.log` and mark "pending T2 integration".
- [ ] **18.3** Dialog-over-meeting Escape check (red until T2 Task 10 lands): meeting open, recordings dialog open, one Escape → only the dialog closes; the meeting view is still mounted. Same red-now/green-at-integration discipline, log `.gauntlet/t3-escape-red.log`.
- [ ] **18.4** Crash-probe check in `resilience.mjs` (red until T2 Task 9 lands): join, then `page.goto(APP + "/?crash=1")` (same context keeps the session cookie) → `.error-boundary` becomes visible, a `canvas` element still exists, `window.__tilework.view` is alive, and the dismiss button clears the boundary with the office still functional. Log `.gauntlet/t3-crash-red.log`.

### Task 19: Gauntlet `e2e-recording` gate + CI workflow hygiene

**Files:** modify `scripts/gauntlet.sh`, `.github/workflows/ci.yml` (and any other workflow with a pinned action or Node version — check `git ls-files .github`).

- [ ] **19.1** `gauntlet.sh` — inside the existing `if [ -z "${GAUNTLET_SKIP_E2E:-}" ]` block, after the `e2e` gate:

```bash
  # Recording journey on the fake SFU + FakeEgress: its own server mode, reusing the
  # binary and client the e2e gate just built (SKIP_BUILD).
  gate e2e-recording bash -c 'recdir=$(mktemp -d "${TMPDIR:-/tmp}/tilework-rec.XXXXXX") && cd e2e && SKIP_BUILD=1 TILEWORK_FAKE_SFU=1 TILEWORK_EGRESS_DIR="$recdir" CI=1 node run.mjs recording'
```

Verify locally: `bash scripts/gauntlet.sh GAUNTLET_SKIP_E2E=...` — no: verify with `GAUNTLET_SKIP_E2E=1 bash scripts/gauntlet.sh` (static gates only, recording gate skipped with e2e) and one targeted `cd e2e && SKIP_BUILD=1 TILEWORK_FAKE_SFU=1 TILEWORK_EGRESS_DIR=<temp> node run.mjs recording` (needs a prior full build of web + server; LiveKit not needed for the fake SFU mode — if it is, put it on PATH). Log `.gauntlet/t3-recording-gate.log`.
- [ ] **19.2** CI workflow: (a) bump `actions/checkout`, `actions/setup-go`, `actions/setup-node`, `browser-actions/setup-chrome` to their **current majors** — verify each on its GitHub releases page during execution, do not guess; (b) `pnpm install` in the e2e job → `pnpm install --frozen-lockfile` — first check whether `e2e/pnpm-lock.yaml` is committed (`git ls-files e2e`); if not, generate and commit it (reproducible CI deps); (c) add server job steps mirroring the local gauntlet gates 49–50: `govulncheck` (`go run golang.org/x/vuln/cmd/govulncheck@latest ./...`) and web `pnpm audit --audit-level high` — fatal, matching the local gate, with a comment saying so; (d) sweep all workflows for a Node 20 pin or deprecated action (`grep -rn "node-version" .github/`); (e) remove any committed debug scripts or `.log` files under `e2e/` found via `git ls-files e2e` (stray probes from earlier rounds). CI runs on the remote — the local verification is YAML sanity + the gauntlet mirror; the remote green run happens only after the user pushes (spec's out-of-scope note).

---

## Phase T4 — docs honesty (builder 4)

### Task 20: Recording truth in privacy docs, FAQ, README

**Files:** modify `docs/privacy-and-security.md` (~line 30), `docs/faq.md` (~line 33), `README.md` (~line 140).

- [ ] Read `docs/decisions/0019-meeting-recording-egress.md`, the recording retention config (`TILEWORK_RECORDING_RETENTION_DAYS`, `TILEWORK_TRANSCRIPT_RETENTION_DAYS`, defaults 30 days in `config.go`), and the consent flow (consent banner + indicator, `recording.mjs`) first. Then replace every "audio/video is not recorded" claim with the truth: what is stored (office chat, transcripts of room speech, MP4 recordings when a moderator starts one), where (SQLite + `TILEWORK_EGRESS_DIR`), retention (30-day default janitor sweep), and the consent model (moderator-only start, live indicator, consent gate). Keep it tight — three to five sentences per site, in the page's existing voice.
- [ ] Verify: `grep -rinE "not recorded|never recorded|no (audio|video) is (recorded|stored)" README.md docs/` returns no contradiction of the feature; `cd site && pnpm install && node build.mjs && node check.mjs` → green. Log `.gauntlet/t4-privacy.log` (list every changed claim, before/after).

### Task 21: `docs/protocol.md` sync with the wire

**Files:** modify `docs/protocol.md`.

- [ ] Enumerate the truth from code: the `tr` frames in both directions (`web/src/net/protocol.ts` + `world.go` `doTranscript`), the `tr`/`wb` rate buckets, `hello.cfg.rec`, and **every** recording/transcript HTTP route from `server.go`'s mux registrations (lines ~352–362 — POST/GET recordings, GET transcripts, and the rest — copy the exact list from the code, all seven). Code is the truth; docs catch up. Cross-check `web/src/net/protocol.ts` already documents `tr` (it must, the client implements it) — if the docs and the type disagree, the **code** wins and the discrepancy is recorded in the log.
- [ ] Verify: the site build/check stays green; the page's frame table and route table match the code enumerations. Log `.gauntlet/t4-protocol.log`.

### Task 22: `status.md` truth + roadmap reconciliation

**Files:** modify `docs/status.md`, `docs/roadmap.md`.

- [ ] `status.md` (~line 36): the false "CI green" claim becomes what actually ran — CI red on `main` since Nov 21 (~30 runs), root cause (shared per-IP auth bucket overflow at the invitation acceptance), fix reference (the spec + this round), and the local evidence files. **Do not write results this round has not produced yet** — the round's measured record (gauntlet runs, suite repeats) is appended by the main session in Phase I after the gates actually run; leave the structure ready (a heading) but no invented numbers.
- [ ] `roadmap.md`: fix the wrong "Out of scope" line (check against `AGENTS.md`'s out-of-scope list — recording is *in* and shipped) and add one reconciling paragraph so the three "what's next" narratives (roadmap, status, README) tell one story: stabilize-and-secure first (this round), then the deferred feature work (breakout rooms, chat depth, meetings-suite completion, hosted pilot). Cross-link instead of duplicating.
- [ ] Verify: site build/check green. Log `.gauntlet/t4-status.log`.

### Task 23: ADRs 0026 (edge trust) + 0027 (CSP)

**Files:** create `docs/decisions/0026-trusted-proxy-and-limiter-keying.md`, `docs/decisions/0027-content-security-policy-from-config.md`.

- [ ] Read `docs/decisions/0022-graceful-shutdown-via-stdin.md` for the house ADR shape (context / decision / consequences including performance, maintenance, install impact — repo convention). 0026 records: the collapse it closes (one shared bucket behind a proxy — CI and the Monday-morning login storm are the same defect), the rightmost-untrusted-hop algorithm, fail-closed on all-trusted XFF, the **only list proxies you control** requirement (unmissable), per-user keying for authenticated accept/switch, and the `TILEWORK_AUTH_RATE` load-test knob. 0027 records: CSP derived from config, the tenant-URL deletion (the Nov-21 "magic string cred" finding), scheme wildcards removed, `img-src`/`frame-src https:` for sandboxed embeds (accepted trade-off: the sandbox + click-gate is the control, non-https embeds are blocked), and the opt-in speech endpoint with its best-effort caveat.
- [ ] Verify: `cd site && node build.mjs && node check.mjs` green (ADRs are auto-globbed into the site; add a `DESCRIPTIONS` entry in `site/build.mjs` **only if** its first paragraph makes a poor snippet — read the build script's rule first). Log `.gauntlet/t4-adr.log`.

---

## Phase I — integration & verification (main session only)

### Task 24: Territory verification + sequential commits

- [ ] `git status --short` — expect only the four territories' files (+ `.gauntlet/` untracked evidence). Resolve any territory bleed before proceeding.
- [ ] Re-run each territory's targeted gates in order (server gofmt/vet/test-race; web tsc + tsc-tests + unit + lint-web; targeted e2e scenarios with own ports; site build/check).
- [ ] Commit per territory with explicit paths only, in this order: T1 (`server/**`, `deploy/Caddyfile`, `deploy/README.md`, `web/src/ui/JoinScreen.tsx`, `web/src/ui/invite.ts`, `web/test/inviteRetry.test.ts`), T2 (`web/src/**` minus JoinScreen/invite, `web/test/recordingError.test.ts`), T3 (`e2e/**`, `scripts/gauntlet.sh`, `.github/**`), T4 (`docs/**`, `README.md`). Commit messages reference the spec. The tree must be buildable after each commit (run the static gates between commits).

### Task 25: Full gauntlet to `GATES GREEN`

- [ ] `bash scripts/gauntlet.sh` (LiveKit on PATH first; multi-hour background timeout). Every gate including the new `e2e-recording`. If a gate fails: fix, re-run, and note the red→green pair in the round record. `.gauntlet/last-gates.log` is the evidence.

### Task 26: Three consecutive full e2e suite runs

- [ ] `cd e2e && node run.mjs` three times in a row (fresh harness DB each run by design). All three must end `ALL SCENARIOS PASSED`, exit 0 — the intermittency margin demands repeats, not one lucky green (spec criterion 1). Record start/end times and the three exit codes in the round record. If a run fails: the runner's new failure summary names the scenario — diagnose, fix, and **restart the three-run count**.

### Task 27: Critics, close findings, round record, final report

- [ ] Spawn the three independent critics (invariants / regression / UX) as subagents with the gauntlet's critic frames, the spec, and `.gauntlet/last-gates.log` (tree fingerprint must match what they review). Every blocker/major closes red→green with a re-run of the affected gates.
- [ ] Append the round record to `docs/status.md` (measured results only: what ran, what passed, the three-run repeat, the critics' verdicts, anything not run) and update the README status table in the same change. Update the spec's status line if any criterion was reinterpreted (e.g. the map-texture measured/not-measured note).
- [ ] Final report to the user with the honest status: VERIFIED / PARTIALLY VERIFIED / FAILED, per the repo rules.

---

## Verification summary (what "done" means)

1. `scripts/gauntlet.sh` → `GATES GREEN` on the integrated tree, including `e2e-recording`.
2. Three consecutive full suite runs green on this host.
3. Every behavioral change has its red→green evidence file under `.gauntlet/`.
4. No blocker or major finding open from the three critics.
5. `docs/status.md` + README status table updated with only what actually ran.
6. Nothing outside the four territories was modified; `.env` untouched; no shared processes or DBs were harmed.

## Out of scope (unchanged from the spec)

Feature work (breakout rooms, chat depth, meetings-suite completion, hosted-pilot slice), bundle code-splitting, bench script argv fix, and anything on the public remote beyond workflow files. The remote CI goes green only after the user pushes. **User action item regardless of this cycle:** rotate the real-looking GitHub/Google OAuth client secrets in the local untracked `.env`.
