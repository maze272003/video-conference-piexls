# 0022: Graceful shutdown via stdin close for Windows test harnesses

Date: 2026-12-02. Status: accepted.

## Context

Whiteboard strokes and interactive notes are kept in memory and saved to SQLite on a
5-second debounce (`boardSaveEvery` in `internal/world`), plus a **final flush** on
graceful shutdown: `main.go` installs a `signal.NotifyContext(os.Interrupt, SIGTERM)`
context, and when it is cancelled the HTTP server drains and `srv.Wait` runs the final
snapshot. The e2e scenario `features` relies on exactly that contract — "whiteboard
survives graceful restart without waiting for debounce": it places a stroke, restarts
the server immediately and asserts the stroke comes back.

On Windows that contract is untestable: Node's `child.kill("SIGTERM")` is a hard
`TerminateProcess` there, so no signal handler runs. The runner stopped the server the
same way on every platform, which meant every Windows run — including the whole browser
suite — restarted the server **ungracefully**: the final flush never executed, the
debounce (5 s) had no time to fire, and `features` timed out waiting for the whiteboard
to restore. Chat history survived the same restart only because chat rows are written
synchronously per message, which masked the gap.

## Decision

- The server gains a second, explicit trigger for the **same** graceful path: with
  `TILEWORK_STDIN_STOP=1` set, a closed stdin cancels the shutdown context exactly like
  a signal (`io.Copy` until EOF, then `stop()`). The drain, the 10 s `srv.Wait` window
  and the final board/notes flush are shared code — no new persistence path.
- The flag defaults to off and `production` startup **refuses** it: production stdin is
  typically closed or null (containers, daemons), where an EOF must never stop the
  server. This keeps invariant 8 (dev and production clearly distinct).
- The e2e runner spawns the server with stdin as a pipe, sets the flag, and on Windows
  stops the server by closing stdin; Unix keeps the real `SIGTERM`, so the signal path
  stays the one exercised on CI and macOS.

## Consequences

- The browser suite proves the same durability contract on every host: a graceful
  restart preserves debounced whiteboard content on Windows as it did on Unix.
- The shutdown trigger is code, not a test hack: the watcher lives in `main.go` next to
  the signal handling, is five lines, and is refused outside dev/test environments.
- A production operator cannot accidentally enable it (refused at startup), and the
  env-var name is documented here and in the runner's comments.
- Verification: `e2e/scenarios/features.mjs` is the end-to-end check (it failed on
  Windows before this decision and passes after); `go vet` and the world/store tests
  cover the flush logic itself.
