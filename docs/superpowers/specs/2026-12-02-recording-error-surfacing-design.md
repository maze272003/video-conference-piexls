# Design: surface the real recording error in the dialog

Date: 2026-12-02
Status: approved (approach A)

## Context

A bug report — "when the meeting is started, clicking Start recording doesn't work" — was
reproduced against the local Docker Compose stack (`docker-compose.local.yml` +
`docker-compose.local.recording.yml`) and traced to the environment, not the recording code:

- A stale `livekit-server.exe` (an e2e-suite leftover in `.run/lk/`) held host port 7880.
- The Compose `livekit` container could therefore never start, while `egress` and `redis`
  auto-restarted fine.
- The browser still connected to `ws://localhost:7880` — the stale e2e LiveKit, which accepts
  the same dev key pair — so meetings worked normally.
- The app's egress calls, however, target `http://livekit:7880` (the Compose-internal
  container), which was down: `StartEgress` failed, the server answered 503
  `recording backend unavailable`, and the dialog collapsed every failure into the generic
  "The recording action failed. Try again."

After freeing the port and bringing the stack up, the whole flow passed through the real
controls (`e2e/verify-compose-recording.mjs`, 8/8: running row, consent pill, stop,
finalized 86 KB MP4, Range playback).

The product defect exposed: the recordings dialog throws away the server's honest error.
The server already returns distinct JSON errors for every case (not configured, backend
unreachable, no live meeting, already recording, moderator only) — the client just never
shows them. `docs/status.md` already listed surfacing them as future work. A second,
smaller defect: the meeting view's ⏺ chip renders even when the server has no recording
configured (`hello cfg.rec` false), while the sidebar entry is already gated.

## Goal

When a recording action fails, the dialog shows the server's actual reason. A server
without recording configured never offers the recording chip in the meeting view.

## Design

### Recording dialog (`web/src/ui/Recording.tsx`)

In `act()`, when the response is not OK, parse the JSON body and map its `error` string
through a constant table:

| Server response (status, body) | i18n key | English text |
| --- | --- | --- |
| 503, `recording is not configured on this server` | `rec.err.notConfigured` | Recording is not configured on this server. |
| 503, `recording backend unavailable` | `rec.err.backend` | The recording backend is unreachable. Check that the livekit and egress containers are running. |
| 409, `no live meeting in this room` | `rec.err.noMeeting` | There is no live meeting in this room. |
| 409, `already recording` | `rec.err.already` | This room is already being recorded. |
| 403, `moderator only` | `rec.err.moderator` | Only a room moderator can do that. |

Unrecognized bodies, non-JSON bodies, and network rejections fall back to the existing
`rec.actionFailed`. All three actions (start / stop / delete) share this code path; the
org-level delete route returns different error strings (for example `admin only`) and is
expected to hit the fallback, not the table. The mapped text goes into the existing `err`
state, which already renders as `role="alert"`.

The mapping is by the server's stable error-string constants (defined in
`server/internal/httpapi/recording.go`); the server is not changed, so the protocol and
`docs/protocol.md` stay untouched.

### Meeting view chip (`web/src/ui/VideoDock.tsx`)

The ⏺ chip in the meeting header renders only when `recAvailable` is true — the store
flag (`hello cfg.rec`) the sidebar entry already gates on. No other behaviour changes.

### i18n (`web/src/i18n.ts`)

The five new English keys above, in the dictionary — never inline strings.

## Testing (red first)

Extend `e2e/scenarios/recording.mjs` (fake-SFU suite, real dialogs):

- Stub `window.fetch` in the page for the recordings POST, answering 503 with the real
  `{"error":"recording backend unavailable"}` body; open the dialog through the real ⏺
  chip; click **Start recording**; assert the specific message renders in the alert. Then
  repeat with `recording is not configured on this server`. Restore the original fetch
  afterwards.
- Assert the ⏺ chip is absent when `recAvailable` is false and present when true (state
  set through the test shortcut; the dialog checks themselves go through the real
  controls, per the repo rule).

The happy path stays covered by `e2e/verify-compose-recording.mjs` against the live
Compose stack (8/8 on 2026-12-02). No Go changes, so no new Go tests; the existing suite
must stay green.

## Docs

- `docs/status.md` and the README status table: this change plus the reproduced diagnosis
  (stale livekit on 7880 → Compose livekit container down → meetings worked, recording
  503'd) and what was run.
- `deploy/README.md`: a short troubleshooting note for the trap — when meetings work but
  recording says the backend is unreachable, check `docker compose ps` for the livekit
  container; a stale local livekit-server on port 7880 keeps it from starting while the
  browser keeps working through the stale server.

## Acceptance criteria

- A 503 backend-unavailable start attempt shows "The recording backend is unreachable…"
  in the dialog (checked through the real controls).
- A 503 not-configured start attempt shows "Recording is not configured on this server."
- An unmapped failure still shows the generic `rec.actionFailed` message.
- The ⏺ chip does not render when the server's `cfg.rec` is false.
- `scripts/gauntlet.sh` reaches `GATES GREEN`; docs and the status table are updated in
  the same change.

## Out of scope

- The `openRecordings` first-workspace / room-name-matching lookup in the dock.
- Any server-side egress health probe or `cfg.rec` semantics change.
- Changing the server's error strings.
