# 0027: Content-Security-Policy derived from config

Date: 2026-12-10. Status: accepted (spec [2026-12-09-stabilize-and-secure](../superpowers/specs/2026-12-09-stabilize-and-secure-design.md); implemented in the same round, verification in [status](../status.md)'s round section).

## Context

`secureHeaders` in `internal/httpapi/server.go` set one `const csp` for every deployment:

~~~text
connect-src 'self' ws: wss: https://tilepixel-2gepyd9e.livekit.cloud wss://tilepixel-2gepyd9e.livekit.cloud
~~~

Two problems and one gap:

- **A magic-string credential.** `tilepixel-2gepyd9e.livekit.cloud` is the old demo
  deployment's LiveKit tenant URL, hardcoded into every response the server sends (the
  Nov-21 audit finding). A deployment pointing LiveKit at its own host still advertised a
  foreign tenant — and the name is a deployment identifier that does not belong in source.
- **Scheme wildcards are wider than the tenant they replaced.** Bare `ws:` and `wss:` allow
  scripts on the page to open a WebSocket to *any* host. Whatever the tenant URL leaked in
  specificity, the wildcards gave away in breadth.
- **The documented embeds could not actually load.** `img-src 'self' data: blob:` and
  `frame-src 'self'` name no `https:` origin, so the documented interactive image and
  embedded-site objects (`ObjectDialog`, maps validated to absolute https URLs without
  credentials) were blocked by the page's own policy in production — the docs and the
  headers disagreed, and the header won in the browser.

## Decision

- **The policy is computed from config, once, per server.** `connect-src` is `'self'` plus
  the host of the configured `TILEWORK_LIVEKIT_URL` in all four schemes (`ws://`, `wss://`,
  `http://`, `https://` of that host). The WebSocket schemes carry the signal socket, which
  the client is handed verbatim — some deployments rewrite the scheme at the proxy. The
  HTTP(S) schemes carry the LiveKit SDK's signal-error probe: when a signal WebSocket fails,
  livekit-client fetches the same origin over plain HTTP(S)
  (`/rtc/v1/validate?access_token=…&join_request=…`) to learn why, and a ws/wss-only policy
  turns that diagnostic into browser console errors while media keeps flowing (observed in a
  real-browser run during this round's gauntlet). No LiveKit URL configured → `'self'` alone.
  The hardcoded tenant URL and the bare `ws:`/`wss:` wildcards are deleted. `http://` on an
  HTTPS-served page stays inert under mixed-content rules, so the additions are safe there.
- **Embeds load, sandboxed.** `img-src` gains `https:` and `frame-src` gains `https:` so
  the documented objects work. This is an accepted, deliberate trade-off: the wildcard is
  broad, but the control is not the CSP — it is the sandbox (no `allow-same-origin`, so an
  embedded frame cannot touch Tilework's origin, cookies or storage) plus the click-gate in
  `ObjectDialog` (an embed or image loads only after an explicit nearby interaction, never
  on page load). Non-https sources stay blocked.
- **Speech is opt-in.** With `TILEWORK_ALLOW_SPEECH=1`, `connect-src` additionally names
  Chrome's built-in Web Speech endpoint (`https://www.google.com/speech-api/`), which the
  meeting-view transcription uses to turn room speech into final text lines. The default
  stays without it: transcription then degrades to off rather than silently sending audio
  to a third-party endpoint the operator never approved. **Best-effort caveat:** the
  endpoint is Google-internal, undocumented and may change without notice — the flag opts
  into a browser vendor's behaviour, not a supported API.
- Everything else in the header set is unchanged (`'unsafe-inline'` stays on `style-src`
  for React's per-element style attributes; media arrive as `blob:`; `frame-ancestors
  'none'`, `object-src 'none'`, `base-uri`, `form-action` as before).
- `headers_test.go` pins the matrix: dev LiveKit URL, production URL, empty URL, speech
  on and off, the embed entries, the four schemes of the SFU host, and the absence of the
  tenant URL and of any bare `ws:` / `wss:` token.

## Consequences

- **Security:** the page's connect surface shrinks from "any WebSocket host plus a foreign
  tenant" to exactly `'self'` and the operator's own SFU host — all four schemes of that
  one host:port, no scheme wildcards. Embedded frames remain
  possible from any https origin, contained by the sandbox and the click-gate — the
  residual risk is an operator embedding a hostile page that their own admin placed on the
  map, which the map-validation and object-permission rules already bound (absolute https
  URLs without credentials, content only sent to a player standing in the area).
- **Performance:** the policy string is built once when the middleware is installed, not
  per request; the header byte count is identical in shape.
- **Maintenance:** a LiveKit URL change flows into the CSP without a code edit; the pinned
  test fails loudly the day someone reintroduces a wildcard or a magic hostname.
- **Install impact:** operators who want browser speech-to-text in meetings must set
  `TILEWORK_ALLOW_SPEECH=1` and accept the caveat above; operators who do nothing keep a
  stricter policy than before. The old tenant URL disappears from every response.
