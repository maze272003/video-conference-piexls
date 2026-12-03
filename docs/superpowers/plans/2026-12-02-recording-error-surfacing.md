# Recording Error Surfacing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A failed recording action in the recordings dialog shows the server's real reason instead of one generic sentence, and the meeting view's ⏺ chip renders only when the server advertises recording.

**Architecture:** A pure helper maps the server's stable recording error strings (from `server/internal/httpapi/recording.go`, unchanged) to i18n keys; the dialog parses a failed response's JSON body and shows the mapped message, falling back to the existing generic text. The meeting view gates its recordings chip on the store's `recAvailable` flag (set from the join payload's `cfg.rec`), exactly like the sidebar entry already does. No server, protocol, or store changes.

**Tech Stack:** TypeScript/React (web client), node:test unit tests under `web/test/`, the repo's CDP e2e suite (`e2e/run.mjs` + `e2e/scenarios/`), the repo gauntlet (`scripts/gauntlet.sh`, `.agents/skills/gauntlet/SKILL.md`).

**Spec:** `docs/superpowers/specs/2026-12-02-recording-error-surfacing-design.md` (approved).

## Global Constraints

- Everything in English; every new user-visible string goes into `web/src/i18n.ts` (never inline) — repo language rule.
- The Go server is NOT modified; `web/src/net/protocol.ts` and `docs/protocol.md` stay untouched (no protocol change).
- The working tree has unrelated deletions (`tilework-spawn-probe-*`). Stage explicit paths only — never `git add -A`, `git add -u`, or `git add .`.
- This host runs PowerShell; repo scripts are bash. Run `scripts/gauntlet.sh` from Git Bash (`bash scripts/gauntlet.sh`). Node/go/pnpm/docker commands work from PowerShell directly.
- The Docker Compose + recording stack from the diagnosis session runs on 127.0.0.1:8080 and holds port 7880 (all four services Up). `e2e/run.mjs` reuses an open 7880 instead of starting its own livekit — that is a supported mode. `livekit-server` is NOT on PATH on this host: if the Compose stack is ever down, bring it back up (Task 4 has the command) before running media scenarios. Do not stop the Compose stack unless a step says to.
- Honesty rules: docs record only what was actually run. Task 4's doc text lists the expected gate results; after running, adjust it to what really ran (a gate that could not run becomes a "not run" line, exactly like previous `docs/status.md` entries).
- Every commit must leave `web` typecheck-clean (`cd web && pnpm exec tsc --noEmit`).

---

### Task 1: Gauntlet brief + error-mapping module + i18n keys (unit-tested)

**Files:**
- Create: `.gauntlet/recording-error-surfacing.md` (git-ignored, never committed)
- Create: `web/src/ui/recordingErrors.ts`
- Create: `web/test/recordingError.test.ts`
- Modify: `web/src/i18n.ts` (after the `"rec.actionFailed"` line)
- Modify: `web/tsconfig.test.json` (include list)

**Interfaces:**
- Consumes: nothing new.
- Produces: `recordingErrorKey(body: unknown): Key | null` exported from `web/src/ui/recordingErrors.ts` (Task 2 imports it); i18n keys `rec.err.notConfigured`, `rec.err.backend`, `rec.err.noMeeting`, `rec.err.already`, `rec.err.moderator` (type `Key` comes from `web/src/i18n.ts`).

- [x] **Step 1: Write the gauntlet brief (repo rule: before touching code)**

Create `.gauntlet/recording-error-surfacing.md` with exactly:

```markdown
# Recording error surfacing — gauntlet brief

Target (user's words): "fix the video recording because when the meeting is started
when I click the start recording it doesn't work." The meeting-start path itself was
verified working (verify-compose-recording.mjs 8/8 after freeing port 7880); the defect
left to fix is that the recordings dialog hides the server's real error.

Baseline: git rev-parse HEAD

Acceptance criteria (observable):
1. A start that fails with 503 "recording backend unavailable" shows text containing
   "recording backend is unreachable" in the dialog's alert, driven through the real
   chip and Start button. Seam: e2e recording scenario (stubbed 503 body).
2. A start that fails with 503 "recording is not configured on this server" shows text
   containing "not configured on this server". Seam: same.
3. An unrecognized error body still shows the generic "The recording action failed.
   Try again." Seam: web/test/recordingError.test.ts (null mapping).
4. The meeting view shows no recordings chip when the server runs without
   TILEWORK_EGRESS_DIR. Seam: e2e meeting-layer scenario (default server).
5. The meeting view shows the chip when recording is configured. Seam: e2e recording
   scenario (TILEWORK_FAKE_SFU=1 + TILEWORK_EGRESS_DIR server).
```

Fill `Baseline:` with the real `git rev-parse HEAD` output (the spec commit).

- [x] **Step 2: Write the failing unit test**

Create `web/test/recordingError.test.ts`:

```ts
// Recording dialog error mapping: server JSON bodies -> i18n keys. Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { recordingErrorKey } from "../src/ui/recordingErrors.ts";
import { t, type Key } from "../src/i18n.ts";

test("maps every known server error to a distinct message", () => {
  const cases: [string, Key, string][] = [
    ["recording is not configured on this server", "rec.err.notConfigured", "Recording is not configured on this server."],
    ["recording backend unavailable", "rec.err.backend", "The recording backend is unreachable. Check that the livekit and egress containers are running."],
    ["no live meeting in this room", "rec.err.noMeeting", "There is no live meeting in this room."],
    ["already recording", "rec.err.already", "This room is already being recorded."],
    ["moderator only", "rec.err.moderator", "Only a room moderator can do that."],
  ];
  for (const [body, key, msg] of cases) {
    assert.equal(recordingErrorKey({ error: body }), key, `body: ${body}`);
    assert.equal(t(key), msg, `message for ${key}`);
  }
});

test("unrecognized and malformed bodies map to null (the dialog keeps its generic text)", () => {
  assert.equal(recordingErrorKey({ error: "admin only" }), null); // org-route delete error: fallback by design
  assert.equal(recordingErrorKey({ error: 42 }), null);
  assert.equal(recordingErrorKey({}), null);
  assert.equal(recordingErrorKey(null), null);
  assert.equal(recordingErrorKey("recording backend unavailable"), null); // bare string is not the mapped shape
});
```

- [x] **Step 3: Run it and verify it fails**

Run (repo root, PowerShell): `node --test web/test/recordingError.test.ts`
Expected: FAIL — `Cannot find module '...\web\src\ui\recordingErrors.ts'` (import error), non-zero exit.

- [x] **Step 4: Add the i18n keys**

In `web/src/i18n.ts`, directly after the line `"rec.actionFailed": "The recording action failed. Try again.",` insert:

```ts
  "rec.err.notConfigured": "Recording is not configured on this server.",
  "rec.err.backend": "The recording backend is unreachable. Check that the livekit and egress containers are running.",
  "rec.err.noMeeting": "There is no live meeting in this room.",
  "rec.err.already": "This room is already being recorded.",
  "rec.err.moderator": "Only a room moderator can do that.",
```

- [x] **Step 5: Create the mapping module**

Create `web/src/ui/recordingErrors.ts`:

```ts
import type { Key } from "../i18n";

// The server's stable error strings (server/internal/httpapi/recording.go) mapped to
// dialog messages. Anything else — including the org-level delete route's errors such
// as "admin only" — intentionally falls back to the generic rec.actionFailed text.
const REC_ERRORS: Record<string, Key> = {
  "recording is not configured on this server": "rec.err.notConfigured",
  "recording backend unavailable": "rec.err.backend",
  "no live meeting in this room": "rec.err.noMeeting",
  "already recording": "rec.err.already",
  "moderator only": "rec.err.moderator",
};

/** Maps one failed recording action's parsed JSON body to its message key, or null. */
export function recordingErrorKey(body: unknown): Key | null {
  const error = (body as { error?: unknown } | null | undefined)?.error;
  if (typeof error !== "string") return null;
  return REC_ERRORS[error] ?? null;
}
```

- [x] **Step 6: Extend the test tsconfig**

In `web/tsconfig.test.json`, change the include to:

```json
  "include": ["src/game/petFollow.ts", "src/ui/recordingErrors.ts", "src/i18n.ts", "test"]
```

- [x] **Step 7: Run the tests and typechecks**

Run: `node --test web/test/recordingError.test.ts`
Expected: PASS — both tests, 0 fail.
Run: `cd web; pnpm exec tsc -p tsconfig.test.json --noEmit`
Expected: no output, exit 0.
Run: `cd web; pnpm exec tsc --noEmit`
Expected: no output, exit 0.

- [x] **Step 8: Commit**

```bash
git add web/src/ui/recordingErrors.ts web/test/recordingError.test.ts web/src/i18n.ts web/tsconfig.test.json
git commit -m "recording: map the server's error strings to dialog messages (unit)"
```

---

### Task 2: Wire the dialog to the mapping (e2e red → green)

**Files:**
- Modify: `e2e/scenarios/recording.mjs` (insert after the "both pages are in the Aurora room group" check, before the "owner starts the recording through the API" comment)
- Modify: `web/src/ui/Recording.tsx` (import + the `act()` failure branch)

**Interfaces:**
- Consumes: `recordingErrorKey` from `web/src/ui/recordingErrors.ts` (Task 1).
- Produces: nothing later tasks depend on.

- [x] **Step 1: Add the red e2e checks**

In `e2e/scenarios/recording.mjs`, directly after the line `check("both pages are in the Aurora room group", true);` insert:

```js
    // the meeting view offers the recordings chip on a configured server (this server
    // runs with TILEWORK_EGRESS_DIR set; meeting-layer covers the unconfigured case)
    check("the recordings chip is offered when recording is configured",
      await owner.page.evaluate(() => !!document.querySelector('.meeting-head button.chip[aria-label^="Recordings for"]')),
      "chip missing on a configured server");

    // the dialog surfaces the server's real reason: the start POST is stubbed in the
    // page with the exact bodies recording.go sends, so both 503 variants are covered
    // without disturbing the real egress flow below (GETs and the /stop POST pass through)
    await clickText(owner.page, "button.chip", "Recordings for");
    await waitFor(() => owner.page.evaluate(() => document.querySelector('[role=dialog]')?.getAttribute("aria-label")?.includes("Recordings") ?? false), { what: "recordings dialog" });
    const stub = (error) => owner.page.evaluate((error) => {
      window.__origFetch = window.__origFetch || window.fetch;
      window.fetch = (u, o) => String(u).endsWith("/recordings") && o && o.method === "POST"
        ? Promise.resolve(new Response(JSON.stringify({ error }), { status: 503, headers: { "Content-Type": "application/json" } }))
        : window.__origFetch(u, o);
    }, error);
    const unstub = () => owner.page.evaluate(() => { if (window.__origFetch) { window.fetch = window.__origFetch; window.__origFetch = null; } });
    const readDialogError = () => owner.page.evaluate(() => document.querySelector('[role=dialog] .error')?.textContent || "");
    for (const [error, phrase] of [
      ["recording backend unavailable", "unreachable"],
      ["recording is not configured on this server", "not configured"],
    ]) {
      await stub(error);
      await clickText(owner.page, "button.primary", "Start recording");
      let text = "";
      try {
        text = await waitFor(async () => {
          const s = await readDialogError();
          return s.toLowerCase().includes(phrase) ? s : false;
        }, { timeout: 5000, what: "dialog error: " + phrase });
      } catch {
        text = await readDialogError(); // report what the dialog actually said
      }
      check("the dialog shows the server's reason (" + error + ")", text.toLowerCase().includes(phrase), text);
      await unstub();
    }
```

- [x] **Step 2: Run the scenario and verify the new checks are red**

Run (repo root, PowerShell — the scenario needs its own server mode; the harness builds web+server and reuses the Compose livekit on 7880):

```powershell
$env:TILEWORK_FAKE_SFU="1"; $env:TILEWORK_EGRESS_DIR=(New-Item -ItemType Directory -Force "$env:TEMP\opencode\rec-egress").FullName; cd e2e; node run.mjs recording; cd ..
Remove-Item Env:TILEWORK_FAKE_SFU, Env:TILEWORK_EGRESS_DIR -ErrorAction SilentlyContinue
```

Expected: FAIL lines `FAIL the dialog shows the server's reason (recording backend unavailable) — The recording action failed. Try again.` and the same for `recording is not configured on this server`; every other check passes (16 of 18); non-zero exit. This is the red baseline: the dialog shows the generic sentence today.

- [x] **Step 3: Wire the dialog**

In `web/src/ui/Recording.tsx`, add the import next to the existing `import { t } from "../i18n";`:

```ts
import { recordingErrorKey } from "./recordingErrors";
```

Replace the failure branch inside `act()` — the line `if (!r.ok) setErr(t("rec.actionFailed"));` — with:

```ts
      if (!r.ok) {
        // the server sends its reason as {"error": "..."} — show it instead of one
        // generic sentence; unmapped bodies and parse failures keep the generic text
        const body: unknown = await r.json().catch(() => null);
        setErr(t(recordingErrorKey(body) ?? "rec.actionFailed"));
      }
```

- [x] **Step 4: Run the scenario again and verify green**

Same command as Step 2. Expected: `PASS the dialog shows the server's reason (recording backend unavailable)` and `PASS the dialog shows the server's reason (recording is not configured on this server)`; 18/18 checks passed; exit 0.

- [x] **Step 5: Commit**

```bash
git add e2e/scenarios/recording.mjs web/src/ui/Recording.tsx
git commit -m "recording: the dialog shows the server's reason, not one generic sentence"
```

---

### Task 3: Gate the meeting-view chip on recAvailable (e2e red → green)

**Files:**
- Modify: `e2e/scenarios/meeting-layer.mjs` (insert after the "meeting view videos flow at full size" check)
- Modify: `web/src/ui/VideoDock.tsx` (hook near the other `useStore` reads + the chip in the meeting header)

**Interfaces:**
- Consumes: store flag `recAvailable: boolean` (already exists: `web/src/store.ts` default `false`, set from the join payload's `cfg.rec` in `web/src/session.ts`).
- Produces: nothing later tasks depend on.

- [x] **Step 1: Add the red check**

In `e2e/scenarios/meeting-layer.mjs`, directly after the check `"meeting view videos flow at full size (not clipped)"` (the block ending with `JSON.stringify(s.videos));`), insert:

```js
    // the recordings chip is server-gated (hello cfg.rec): this suite's server runs
    // without TILEWORK_EGRESS_DIR, so the meeting view must not offer recording at all
    check("the recordings chip is hidden when the server has no recording configured",
      await a.page.evaluate(() => !document.querySelector('.meeting-head button.chip[aria-label^="Recordings for"]')),
      "chip rendered without a configured recording backend");
```

- [x] **Step 2: Run meeting-layer and verify the check is red**

Run (repo root, PowerShell): `cd e2e; node run.mjs meeting-layer; cd ..`
Expected: FAIL `the recordings chip is hidden when the server has no recording configured — chip rendered without a configured recording backend`; all other checks pass (22 of 23); non-zero exit. (The default e2e server sets no `TILEWORK_EGRESS_DIR`, so `cfg.rec` is false — but today's chip renders regardless.)

- [x] **Step 3: Gate the chip**

In `web/src/ui/VideoDock.tsx`, inside `MeetingWorkspace`, directly after the line `const err = useStore((s) => s.deviceError);` insert:

```tsx
  // the server said at join time whether recording exists at all (hello cfg.rec): an
  // unconfigured server never offers the chip — the sidebar entry is gated the same way
  const recAvailable = useStore((s) => s.recAvailable);
```

Then replace the chip line in the meeting header:

```tsx
        <button className="chip" onClick={() => void openRecordings()} aria-label={t("rec.open", { room: label })} title={t("rec.open", { room: label })}>⏺</button>
```

with:

```tsx
        {recAvailable && <button className="chip" onClick={() => void openRecordings()} aria-label={t("rec.open", { room: label })} title={t("rec.open", { room: label })}>⏺</button>}
```

- [x] **Step 4: Run both scenarios and verify green**

Run: `cd e2e; node run.mjs meeting-layer; cd ..`
Expected: 23/23 checks passed, exit 0 (chip absent on the unconfigured server).
Run the Task 2 Step 2 command again.
Expected: 18/18 checks passed, exit 0 — including `the recordings chip is offered when recording is configured` (guards against over-hiding on the configured fake-SFU server).

- [x] **Step 5: Commit**

```bash
git add e2e/scenarios/meeting-layer.mjs web/src/ui/VideoDock.tsx
git commit -m "meeting view: offer the recordings chip only when the server advertises recording"
```

---

### Task 4: Docs, full gauntlet, critics, compose re-verification

**Files:**
- Modify: `deploy/README.md` (the "Disabling recording" bullet + a new troubleshooting bullet)
- Modify: `docs/status.md` (new dated entry after the 2026-12-02 recording paragraph, i.e. after the "Also corrected: …" paragraph)
- Modify: `README.md` (status table row after the "Meeting recording (2026-12-02)" row)

**Interfaces:**
- Consumes: all previous tasks' behaviour.
- Produces: the repo's required documentation and evidence trail.

- [x] **Step 1: Update deploy/README.md**

In `deploy/README.md`, replace the bullet starting `- **Disabling recording:** remove \`TILEWORK_EGRESS_DIR\`…` (which ends `…it does not surface the server's reason.`) with:

```markdown
- **Disabling recording:** remove `TILEWORK_EGRESS_DIR` from the app service; the API then answers 503, the server stops advertising recording in the join config, and the meeting view's recordings chip and the sidebar's room entry hide. A failed dialog action now shows the server's reason (for example "recording is not configured on this server") instead of a generic failure text.
```

Then, directly after the `- **Local stack:** …` bullet, add:

```markdown
- **Meetings work but recording says the backend is unreachable:** the app calls the egress API through the compose-internal `livekit` service while browsers connect to the published port — a stale local `livekit-server` holding host port 7880 keeps the compose `livekit` container from starting, while meetings still work through the stale process (it accepts the same dev key pair). Run `docker compose -f deploy/docker-compose.local.yml -f deploy/docker-compose.local.recording.yml ps`: if `livekit` is not Up, free port 7880 (on Windows: `netstat -ano | findstr :7880`, then stop the owning process) and start the stack again.
```

- [x] **Step 2: Add the status entry and README row**

In `docs/status.md`, after the paragraph starting `Also corrected: \`deploy/README.md\` claimed the UI hides recording controls…` (the last paragraph of the 2026-12-02 recording entry), insert:

```markdown
On 2026-12-02 the recordings dialog stopped swallowing the server's reason (the diagnosis of a "start recording does not work" report): a failed start/stop/delete now maps the server's stable error strings to five i18n messages — backend unreachable (pointing at the livekit/egress containers), not configured, no live meeting, already recording, moderator only — and unrecognized bodies keep the generic text; the meeting view's ⏺ chip renders only when the join config advertises recording (the sidebar entry was already gated). The report itself was environmental, recorded here for the next person: a stale e2e `livekit-server.exe` held host port 7880, so the Compose livekit container never started while the browser's meetings worked through the stale process (same dev key pair); freeing the port restored the stack and the full flow passed `e2e/verify-compose-recording.mjs` 8/8 before any code change. Red checks: the fake-SFU `recording` scenario gained stubbed-503 dialog checks and a chip-presence check (18/18), `meeting-layer` gained the chip-hidden-without-EGRESS_DIR check (23/23), and `web/test/recordingError.test.ts` covers the mapping table including the fallback. Gates: `scripts/gauntlet.sh` GATES GREEN (whole suite). Not run: `go test -race` on this host has no cgo (see the entry above) — replace this line with what actually ran.
```

In `README.md`, after the `| Meeting recording (2026-12-02): …` status-table row, insert:

```markdown
| Recording error honesty (2026-12-02): a failed recording action in the dialog shows the server's real reason (backend unreachable, not configured, no live meeting, already recording, moderator only) instead of one generic sentence, and the meeting view's recordings chip hides when the server does not advertise recording; the mapping is unit-checked and driven through the real dialog with stubbed 503 bodies. The triggering report was a stale local livekit-server holding port 7880 — the Compose livekit container never started while meetings kept working through the stale process; recorded as a Self-hosting troubleshooting note | **pass**: fake-SFU `recording` 18/18, `meeting-layer` 23/23, `web/test/recordingError.test.ts`, whole-suite gauntlet; see [Status](docs/status.md) |
```

- [x] **Step 3: Run the full gauntlet**

Run (Git Bash, repo root): `bash scripts/gauntlet.sh`
Expected final line: `GATES GREEN` (gofmt, go-vet, go-test-race, tsc, tsc-tests, vite-build, web-lint, web-unit, site-build, dep checks, and the whole default browser suite including `meeting-layer`).
If exactly the `go-test-race` gate fails with a cgo/C compiler error (host limitation already recorded in earlier status entries), run every other gate exactly as `scripts/gauntlet.sh` defines them (lines 40–53) plus `cd e2e && CI=1 node run.mjs` and record `go test -race not executed (no cgo on this host)` in the status entry. Any other failure is a real defect: fix it and re-run.
Then adjust the status entry and README row from Step 2 to exactly what ran (honesty rules); the recorded check counts must match the actual output.

- [x] **Step 4: Re-verify the real-egress happy path on the Compose stack**

Rebuild the running stack with the new client, then re-run the standalone verification:

```powershell
docker compose -f deploy/docker-compose.local.yml -f deploy/docker-compose.local.recording.yml up -d --build
cd e2e; $env:TILEWORK_APP="http://127.0.0.1:8080"; $env:TILEWORK_API="http://127.0.0.1:8080"; $env:TILEWORK_SHARED_OFFICE="1"; node verify-compose-recording.mjs; cd ..
Remove-Item Env:TILEWORK_APP, Env:TILEWORK_API, Env:TILEWORK_SHARED_OFFICE -ErrorAction SilentlyContinue
```

Expected: `8/8 checks passed` (running row, consent pill, ~20 s record, stop, completed with file, Range playback, no dialog error). If Docker Desktop is not running at execution time, mark this step "not run" in the status entry instead of claiming it.

- [x] **Step 5: Critics round (repo gauntlet)**

Follow `.agents/skills/gauntlet/SKILL.md` steps 4–5 with the brief from Task 1: dispatch the three critics (`critics/ux.md`, `critics/invariants.md`, `critics/regression.md`) as fresh-context subagents, each receiving the brief, the baseline (the `git rev-parse HEAD` recorded in the brief), `git diff <baseline>`, and `.gauntlet/last-gates.log`. Triage findings (blocker/major/minor); fix blockers and majors with new red checks and re-run the gates; list unfixed minors in the brief. Without subagents, run three separate labeled self-review passes.

- [x] **Step 6: Commit**

```bash
git add deploy/README.md docs/status.md README.md
git commit -m "recording: docs for error surfacing and the stale-livekit port trap"
```

---

## Self-review notes

- Spec coverage: the five i18n keys and the fallback (Task 1), the dialog mapping via real controls with both 503 bodies (Task 2), the chip gating both directions — presence on the configured fake-SFU server (Task 2's recording check) and absence on the unconfigured default server (Task 3's meeting-layer check) — plus the docs/status/README/deploy updates and the full gauntlet with critics (Task 4). The compose happy path is re-verified (Task 4 Step 4).
- No placeholders: every code step carries the exact code; every run step carries the exact command and expected result.
- Type consistency: `recordingErrorKey(body: unknown): Key | null` is defined in Task 1 and consumed verbatim in Task 2; the store flag `recAvailable` already exists (consumed in Task 3); the i18n keys are created before any `t()` call uses them.

---

## Execution notes (2026-12-03, orchestrator)

Executed by parallel subagents (Tasks 1+2, 3, 4) with per-task review, then the critics
round. Every step above ran; three deviations from the letter of the plan:

- **Task 2's chip-presence check became a sidebar-entry check.** Under
  `TILEWORK_FAKE_SFU=1` the meeting view never mounts (fake tokens never connect), so
  the chip cannot render there; the sidebar entry is gated by the same server
  `cfg.rec` flag. Chip presence on a real configured server is proven by the Compose
  verification (8/8, chip-clicked) and the UX critic's independent real-SFU run (chip
  present at all three sizes, chip-opened dialog shows the mapped reason).
- **Task 4 Step 3's whole-suite GATES GREEN is not achievable on this shared host.**
  A concurrent workflow's live edits fail the tree-integrity gate; the isolated
  worktree run (pinned `24339ab`: 11/11 static gates PASS, 20/33 default scenarios
  green, `meeting-layer` 45/45 with real media) exposed a pre-existing Windows gap in
  `e2e/scenarios/access.mjs` (it spawns `bin/tilework`, which `run.mjs` never builds on
  Windows) that aborts the last 12 scenarios. Recorded with a suggested fix in
  `docs/status.md`, deliberately not applied — runner infrastructure was being actively
  changed by the concurrent workflow.
- **The critics round found and fixed one major.** `6bd9e28`: the plain-object lookup
  let a prototype-key body hand React a non-string child and unmount the whole UI
  (no error boundary); fixed with an own-keys lookup, unit and scenario red→green
  (19/19). Unfixed minors and pre-existing items are listed in `docs/status.md` and
  the brief's round outcome.
