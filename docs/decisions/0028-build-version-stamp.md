# 0028: Build version stamp for the update banner

Date: 2026-12-12. Status: accepted.

## Context

Tilework ships as a self-hosted binary: updates land when an operator pulls a new image
and restarts the container. Browsers, however, cache the client bundle for as long as
that tab stays open, so a player can sit in an office that is several releases behind the
server they are talking to — with no signal that a refresh would change anything. There
is no update channel and no telemetry, so the server is the only party that can tell a
client "you are old".

What is missing is a shared notion of *which build is running* on both ends of the
WebSocket, plus a client-side rule for turning a mismatch into a non-intrusive notice.

## Decision

- The server binary carries a build stamp: `internal/config.Version` (default `"dev"`)
  is set at link time with `-ldflags -X tilework/internal/config.Version=<git short
  commit>`. The Docker build exposes it as `ARG TILEWORK_VERSION`; `TILEWORK_VERSION`
  overrides it through the environment for tests and e2e. Source runs keep `"dev"`.
- The stamp rides the **existing** `hello` message as `cfg.ver` ("" or "dev" is omitted
  from the wire). No new endpoint, no new background loop, no per-frame traffic.
- The client compares `cfg.ver` with the last value it acknowledged in localStorage:
  first sighting is stored silently, a *change* shows an update banner, same-or-dev does
  nothing. The client **never reloads itself**; the banner is a suggestion the user acts
  on when free. While a conversation is live the banner is deferred until the call ends —
  a mid-call reload would drop the user out of the meeting they are in.
- Unstamped builds degrade to today's behaviour: no version on the wire, no banner, no
  harm.

## Consequences

- `deploy/Dockerfile` gains `ARG TILEWORK_VERSION=` and passes it via ldflags; the
  compose/CI build can stamp with `$(git rev-parse --short HEAD)`.
- `TILEWORK_VERSION` as an environment override keeps e2e deterministic (the suite sets
  a known version and asserts the banner flow) without rebuilding.
- Dev/source runs never banner, so the feature cannot nag contributors or tests.
- The stamp is advisory metadata, not a capability: an old client still works, and the
  server does not enforce version matching on connections.
- Verification: `go build`/`go vet` cover the config plumbing; the Docker stamp is
  checked by building with `--build-arg TILEWORK_VERSION=teststamp` and reading the
  joined hello; the banner decision core is unit-tested client-side (`web/test`).
