# 0026: Trusted proxies and per-user limiter keying

Date: 2026-12-10. Status: accepted (spec [2026-12-09-stabilize-and-secure](../superpowers/specs/2026-12-09-stabilize-and-secure-design.md); implemented in the same round, verification in [status](../status.md)'s round section).

## Context

The auth-family rate limiter (`register`, `login`, `recover`, OAuth start/callback, org
create/switch, join-info, invitation preview/accept) keyed every request by the peer address
alone — `RemoteAddr`, nothing else (`clientIP` in `internal/httpapi/limiter.go`) — with one
token bucket per key: 0.5 tokens/s, burst 10. Two deployments collapse that key into one
bucket for many unrelated users:

- **The e2e suite.** Every request — each scenario's registers, logins, org switches,
  join-requests, invitation previews and accepts — originates from `127.0.0.1`. CI has been
  red since 21 November 2026 (~30 runs) on exactly this: the invitation-acceptance POST is
  the tail of one shared demand curve, takes the 429, the client dead-ends on the raw
  `"rate limited"` string and never navigates, and the scenario times out after 20 s
  (reproduced and root-caused 2026-12-09; evidence in `.gauntlet/repro-*1209*`).
- **Production behind the documented reverse proxy.** The Caddy/Compose topology routes the
  whole office through one proxy address, so a Monday-morning login storm mass-429s with zero
  server-side evidence, and one busy user exhausts the shared accept budget for everyone.

One defect, two victims. Fixing the test alone (raising the rate) would leave the production
twin intact.

## Decision

- **Edge trust is explicit and opt-in.** `TILEWORK_TRUSTED_PROXIES` (comma-separated IPs or
  CIDR ranges, default empty) lists the peers allowed to speak for the real client via
  `X-Forwarded-For`. Empty keeps today's behaviour exactly: the header is ignored.
- **Rightmost-untrusted hop.** `clientIP` becomes a pure, table-testable function
  (`ipFromRequest`): when the direct peer is in a trusted network, walk `X-Forwarded-For`
  right-to-left past trusted proxy hops; the first untrusted entry is the client. A forged
  header from an untrusted peer is ignored entirely — it must not buy rate budget.
- **Fail closed.** When every hop is trusted, or the header is absent or unparseable, the
  peer address itself is the key: the bucket fails closed onto the proxy, never onto a
  spoofable hop.
- **Per-user budgets for authenticated accept/switch.** `acceptInvitation` and `switchOrg`
  acquire a second limiter key on the session's user ID (the pattern `joinrequest.go` already
  uses), resolved after the session check and before any store write; the IP-keyed guard
  stays in front of the unauthenticated path so unauthenticated hammering remains
  rate-limited. Keys are bare integers and cannot collide with dotted address keys.
  Unauthenticated endpoints (register, login, recover, OAuth, invitation preview) stay
  IP-keyed — they are the abuse surface.
- **A load-test knob, not a production knob.** `TILEWORK_AUTH_RATE` (default 0.5, must be
  positive) mirrors the existing `TILEWORK_JOIN_RATE`: the e2e harness raises it because
  journey tests are not limiter-enforcement tests; limiter semantics are unit- and
  handler-tested. Production keeps the default.
- Deploy wiring (`Caddyfile` comment, self-hosting note): behind Caddy, set
  `TILEWORK_TRUSTED_PROXIES` to the proxy's Docker network range.

## Consequences

- **Security — the unmissable rule: only list proxies you control.** A trusted network can
  set `X-Forwarded-For` for everyone behind it; listing a range you do not control hands
  per-IP rate budget to whoever can spoof a header from it. The default (empty) is safe and
  unchanged; production guard rails are untouched.
- **Performance:** the trust list is parsed once at config load into `*net.IPNet`s; the
  per-request cost is one loop over a small list on auth endpoints only, off the world tick
  and the WebSocket path entirely.
- **Maintenance:** `ipFromRequest` is a pure function with a table test (untrusted peer,
  forged header, single proxy, multi-hop chain, all-trusted fallback, IPv6, ports, garbage
  entries, no-trust-configured); the per-user guard follows the existing `joinrequest.go`
  shape rather than introducing a second limiter type. The `invitation-navigation` scenario —
  the reproduction — is the regression test, and it must stay green across three consecutive
  full-suite runs.
- **Install impact:** operators behind a reverse proxy add one env var to get per-client
  fairness; operators without a proxy change nothing. The e2e runner and load generators get
  the `TILEWORK_AUTH_RATE` escape hatch the join-rate already had, so a shared-host suite run
  can no longer be starved by its own auth traffic.
