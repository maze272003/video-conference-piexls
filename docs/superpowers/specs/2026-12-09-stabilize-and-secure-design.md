# Design: stabilize & secure — CI-red root cause, limiter fairness, shutdown drain, client resilience, test truthfulness

Date: 2026-12-09
Status: approved (one gauntlet round, parallel builders on disjoint territories; CSP keeps sandboxed embeds; Web Speech behind an opt-in flag)

## Context

Five read-only expert audits (security, backend, frontend, QA, product) triaged the codebase into
P0–P3 findings. The user chose the **Stabilize & secure** cycle: fix the P0/P1 findings plus the
cheap P2/P3 tail; feature work is deferred to a later cycle.

The execution shape (approved): one gauntlet round, four parallel builder agents on disjoint file
territories, integrated and verified in the main session, then the repo's three independent critics.

Two sub-decisions (approved): keep the documented embedded-sites/images objects and fix CSP to
actually allow them (the sandbox + click-gate stays the control); Web Speech transcription gets a
`TILEWORK_ALLOW_SPEECH` opt-in that adds Google's speech endpoint to `connect-src`.

### The CI red: root cause (measured and reproduced on 2026-12-09)

CI has been red since Nov 21 (≈30 consecutive runs on `main`, failing on an assets-only commit).
The full default suite reproduced the failure locally on this host
(`.gauntlet/repro-ci-red-1209.log`): scenario `invitation-navigation` fails at
"timeout waiting for acceptance lands in the organization" (20 s wait, after the Accept button was
clicked), and `run.mjs` aborts the remaining scenarios on the first throw (single `try/catch`
around the scenario loop, `e2e/run.mjs:108`).

The complete causal chain, each link independently verified:

1. **The acceptance POST never succeeded server-side.** The failing run's database
   (`.gauntlet/repro-ci-red-1209.db`, copied from the harness): the scenario's invitation has
   `uses=0, status=pending`, and the registering user (id 16) has **no** `organization_members` row
   — although the account and a live session exist. Membership can only land through
   `POST /api/invitations/{token}/accept`: `AuthScreen`'s register form never sends the `invite`
   field (`web/src/ui/AuthScreen.tsx` builds `{email, password, name}`), so the atomic
   register-time consumption path in `auth.go` (`req.Invite`) is never taken by the web client.
2. **The rejection was guard-level.** The server log shows total silence after the registration
   (`account registered user 16`, then nothing): no error log, no DB write. A 429 from the
   `authLim` guard is the only failure mode that produces exactly this signature (a 401 is
   excluded — the session row exists and the request is same-origin; a 500 would be logged).
3. **The whole suite shares one rate-limit bucket.** `authLim` is keyed by `clientIP(r)`
   (`RemoteAddr` only, `server/internal/httpapi/limiter.go:57`), 0.5 tokens/s, burst 10. Every
   e2e request — every scenario's registers, logins, org switches, join-requests, invitation
   previews and accepts — comes from `127.0.0.1`. One bucket for ~16 users across 7 scenarios.
4. **The demand curve overflows the bucket exactly at the acceptance step.** Empirical probe
   against a fresh server (`.gauntlet/repro-limiter-probe-1209.log`): 12 requests 200 ms apart →
   the 12th is 429 (burst 10 + refill, decrement confirmed); 20 requests 900 ms apart — the
   suite's measured demand in the invitation-navigation window — → **429 at request #18 and #20**.
   The acceptance POST is the tail of that demand curve.
5. **The client dead-ends.** `JoinScreen.accept()` on `!r.ok` renders the raw server string
   (`"rate limited"`, no i18n mapping — unlike `AuthScreen`, which maps it to `auth.error.rate`)
   and never navigates. The scenario waits 20 s for a dashboard that never renders.
6. **Chronology and intermittency.** The scenario landed Nov 20; CI red from Nov 21. The margin
   between green and red is ~1 token (~1 s of pacing): the scenario passes standalone and on a
   quiet host (`.gauntlet/repro-invnav-standalone.log`, `.gauntlet/repro-invnav-prefix.log`,
   both ending `ALL SCENARIOS PASSED`), and fails under load — my first full-suite run died
   exactly at this wait while five background agents were finishing. The Dec-1 status note
   describes the identical signature (20 s invitation-acceptance wait, 27 s of server silence
   after the registration landed).

Correction of an earlier suspicion: a standalone run of the scenario was believed to "pass 10/10
yet exit 1" — that was a PowerShell `2>&1` display artifact, not a runner bug; the runner's exit
logic (`process.exit(ok ? 0 : 1)`) is sound. The only real runner defect in this area is the
abort-on-first-throw.

**The production twin (P1).** The same IP-only keying means every user behind one reverse proxy —
the documented Caddy/Compose production topology (`deploy/Caddyfile`) — shares a single 0.5 rps
auth bucket. A login storm (for example an office logging in on a Monday morning) mass-429s with
zero server-side evidence, and the client dead-ends exactly like the test. One defect, two
victims: CI and production. The fix below addresses both, and the e2e suite becomes its
regression test.

## Goal

- CI green again, honestly: the suite reproduces the failure, the fix removes it, and the runner
  no longer turns one flaky scenario into a whole-suite abort.
- Rate limits that are fair behind a reverse proxy and per-account where the request is
  authenticated, with edge trust made explicit and configurable.
- A shutdown that does not silently drop the last positions, chat rows and audit rows.
- A client that degrades visibly (error boundary, translated errors, guarded parsing) instead of
  white-screening or dead-ending.
- Docs and protocol pages that tell the truth about what is recorded, what the CSP allows, and
  what CI actually runs.

## Design

### T1 — Server reliability & security

**Rate limiting (`limiter.go`, `config`, affected handlers).**

1. *Edge trust:* new `TILEWORK_TRUSTED_PROXIES` (comma-separated CIDRs, default empty = exactly
   today's behavior). `clientIP(r)` becomes a pure, table-testable function: if the peer
   (`RemoteAddr`) matches a trusted network, take the **rightmost untrusted** `X-Forwarded-For`
   hop (walking left past trusted proxy hops); otherwise use `RemoteAddr` and ignore `XFF`
   entirely (a forged `XFF` from an untrusted peer must not buy rate budget). Production guard
   rails unchanged: the knob is opt-in; the Caddyfile/Compose get an explicit comment wiring
   (`deploy/README.md` note included). One ADR records the trust model and the collapse it closes.
2. *Per-account fairness for authenticated endpoints:* `acceptInvitation` and `switchOrg` acquire
   a second key on the session's user ID (the pattern `joinrequest.go:57` already uses),
   resolved **after** the session check but **before** any store write; the IP-keyed guard stays
   in front so unauthenticated hammering remains rate-limited. Unauthenticated endpoints
   (register, login, recover, oauth start/callback, invitation preview) stay IP-keyed — they are
   the abuse surface. This alone un-shares the e2e suite's bucket at exactly the request that
   fails today (each scenario user gets their own accept/switch budget) and stops one busy user
   from exhausting the office's shared accept budget behind a proxy.
3. *Load-test knob:* `TILEWORK_AUTH_RATE` (default 0.5), mirroring the existing
   `TILEWORK_JOIN_RATE` pattern in `config.go` — for load generators, not for production tuning.

**Client side of the 429 (`web/src/ui/JoinScreen.tsx`).** `accept()` maps `"rate limited"` to an
i18n key (reusing the auth screen's `auth.error.rate` text) instead of rendering the raw server
string, and retries once after ~2.5 s when the response was 429 (the bucket refills one token per
2 s) — bounded to a single retry, then shows the translated error. The invitation preview's 429
path (`invite.state.invalid` today) maps to the same rate-limit key.

**Graceful-shutdown drain (`server/internal/world/world.go`, `httpapi` workers).** `World.Run`'s
`ctx.Done` branch walks its player list through the **existing** `removePlayer` path (which fires
`OnLeave` → position save) instead of only flushing boards. The `savePositions`, `chat` and
`audit` workers switch from "return on cancel" to "drain the bounded queue under a fresh bounded
context, then return" — the pattern the debounced whiteboard final flush already uses. Queues
stay bounded (invariant 4); the drain context is bounded (5 s) so shutdown cannot hang.

**CSP derived from config (`server.go secureHeaders`).** The LiveKit `connect-src` host comes
from `cfg.LiveKitURL` (both `ws://` and `wss://` forms of the configured host); the hardcoded
`tilepixel-2gepyd9e.livekit.cloud` tenant URL and the scheme wildcards (`ws:` / `wss:`) are
deleted. `img-src` gains `https:` and `frame-src` gains `https:` so the documented
embedded-sites/images objects work in production (the sandbox — no `allow-same-origin` — and the
click-gate in `ObjectDialog` remain the control; recorded in the CSP ADR as an accepted
trade-off). When `TILEWORK_ALLOW_SPEECH=1` is set, `connect-src` additionally names Chrome's
speech service endpoint; default remains without it, and the limitation is documented. The
never-run day-1 CSP spike from the old plan finally gets its measurement: the built client is
loaded under the new headers with speech on and off.

**Invisibility leaks (`world.go`).** Direct chat to an invisible target is dropped exactly like a
missing player (no delivery oracle). `evPresence` maps status through the existing `publicStatus`
helper and invisible players are excluded from the online list (consistent with the head counts).

**Small tail.** `workspace.go`'s duplicated `reloadWorkspaceMap` call is removed; dead code
(`resetOcc`, the unused `errBadOrigin` sentinel) is deleted.

### T2 — Client resilience

- **Error boundary:** one ~40-line class component `ErrorBoundary` (React has no hook for this)
  wrapping the office screen tree — the React UI host, **not** the Pixi canvas or its ticker
  (invariant 7). Fallback is i18n'd with a reload action; the office survives a dialog crash.
- **Dialog/Escape ownership:** a module-level modal stack in `Modal.tsx` — push on mount, pop on
  unmount; only the topmost modal handles Escape (with `stopImmediatePropagation`). The meeting
  view's own Escape handler additionally yields while any `.scrim` dialog is open, so
  stacked dialogs stop leaking Escape to the meeting.
- **GPU texture leak:** `WorldView.destroy()` tears down the baked map texture exactly like
  `setMap()` already does (≈24 MB per office visit today).
- **Meeting input lock:** movement and interact (`X`) are blocked while the meeting view is open,
  mirroring the documented Teams-like semantics (the sidebar's `.meeting` guard already hints at
  it); emotes and hand-raise stay allowed as deliberate social signals.
- **Recording dialog hardening:** `recStatusKey` uses `Object.hasOwn`; status/error strings map
  through the existing whitelist pattern (`recordingErrors.ts`) — never raw `r.error`.
- **Socket hardening:** `JSON.parse` in `socket.ts` is guarded; protocol violations are counted
  and the connection is closed instead of throwing.
- **Transcript backfill:** `r.ok` checks, a `live` cancellation flag, and workspace resolution
  from the session's actual conversation state instead of the first-workspace guess.

### T3 — Test truthfulness, runner & CI

- `invitation-navigation`: the acceptance wait fails fast with the banner's error text in the
  failure detail (self-diagnosing), and asserts the real outcome (the `/api/me` org membership)
  rather than only a DOM node.
- Runner (`e2e/run.mjs`): per-scenario `try/catch` (fail-and-continue with a final summary),
  per-scenario timeout (a hung scenario fails instead of hanging the suite), `waitFor` surfaces
  the last thrown exception in its timeout message, the LiveKit log path is printed at startup.
- `security` scenario: tampered/expired token verdicts must be the **SFU's authorization error**;
  transport flakes retry within a bounded budget and are reported as unmeasured, never as pass;
  no verdict = failed check.
- `access` scenario: spawns the binary the runner actually built (`ctx.exe`/the same `exe`
  variable) and null-guards spawn results — fixes the Windows fresh-checkout abort that skips 12
  scenarios.
- `meeting-layer`: the phone-width check asserts on whichever container is actually mounted (no
  vacuous pass).
- New gauntlet gate `e2e-recording` (the fake-SFU recording scenario), out of the default
  server mode.
- CI workflow: action bumps to current majors (removes Node-20 deprecation noise), explicit
  runner image decision, `pnpm install --frozen-lockfile` for `e2e`, `govulncheck` +
  `pnpm audit --audit-level high` steps, and the committed debug scripts/log removed from `e2e/`.

### T4 — Docs honesty

- `docs/privacy-and-security.md`, `docs/faq.md`, `README.md`: the "audio/video is not recorded"
  claims are corrected to the truth (what is stored, where, retention, consent model) —
  LiveKit egress recording exists and is recorded in `recordings`/`transcripts` when enabled.
- `docs/protocol.md`: the `tr` frames both directions, the `tr`/`wb` rate buckets, the
  recording/transcript HTTP routes, and `hello.cfg.rec`.
- `docs/status.md`: the false "CI green" claim is corrected to what actually runs; this round's
  record (root cause, fix, evidence) is added. `roadmap.md`'s "Out of scope" line is fixed and
  the three competing "what's next" narratives get one reconciling paragraph.
- ADRs: one for the edge-trust/limiter model, one for the CSP policy (including the embed and
  speech decisions).

## Acceptance criteria (red-first, per the gauntlet)

1. Limiter: a table test for `clientIP` (trusted/untrusted/forged/multi-hop XFF); handler tests
   that two sessions behind one IP each get their own accept budget while unauthenticated
   hammering is still IP-limited; the `invitation-navigation` scenario — the reproduction — goes
   green and stays green across three consecutive full-suite runs on this host.
2. Runner: a temporarily-injected hung scenario fails its own gate and the suite continues (red
   check before the fix); the injected failure's summary names it.
3. Shutdown drain: a world test asserting `OnLeave` fires for connected players on cancellation
   and positions land in the store; an httpapi test asserting queued chat/audit rows persist
   after ctx cancel.
4. CSP: `headers_test.go` pins the matrix (dev LiveKit URL, prod URL, speech on/off, embed
   entries, no tenant URL, no scheme wildcards).
5. Error boundary: a red check where a forced render throw inside a dialog shows the fallback,
   the office keeps running, and the suite stays green.
6. Dialog registry: red checks for stacked dialogs (only topmost closes) and dialog-over-meeting
   (meeting does not also react).
7. Map texture: unit-level check plus an honest measured/not-measured note for the memory delta
   across office toggles.
8. Meeting lock: `X` under an open meeting view opens nothing; WASD never predicts movement.
9. Recording hardening: an unknown status key renders the fallback, never a raw string.
10. Docs: `site/build.mjs` + `site/check.mjs` stay green; the privacy page contains no "not
    recorded" claim that contradicts the recordings feature.

## Verification

1. Red-first checks committed with (or before) each fix, per the gauntlet.
2. Full `scripts/gauntlet.sh` to `GATES GREEN` on the integrated tree, including the new
   `e2e-recording` gate.
3. Three full consecutive e2e suite runs on this host (the intermittency margin demands repeats,
   not a single green run).
4. The three independent critics (invariants / regression / UX); every blocker and major closed
   red→green; re-run.
5. Execution: four parallel builder agents on the disjoint territories T1–T4 (file sets do not
   overlap), integrated in the main session — the repo's proven Discord-round pattern.

## Out of scope (this cycle)

Feature work (breakout rooms, chat depth, meetings-suite completion, hosted-pilot slice), bundle
code-splitting (the 1.36 MB single chunk is documented, not split), bench script argv fix, and
anything on the public remote beyond the workflow files themselves. The green run on the fork
happens after the user pushes.

**User action item regardless of this cycle:** rotate the real-looking GitHub/Google OAuth client
secrets in the local untracked `.env` (shared checkout; I do not touch it).

## Risks

- The shared host can flake long runs — mitigated by the runner's private port set, the new
  per-scenario timeout (flakes become diagnosable failures, not hangs), quiet-host re-runs, and
  the three-run repeat rule.
- Another live git worktree exists on this machine; every edit is preceded by a `git status`
  check and files outside the four territories are not touched.
- The trusted-proxy knob is a security-sensitive default-off switch; the ADR and the config
  guard-rails section must make the "only list proxies you control" requirement unmissable.
