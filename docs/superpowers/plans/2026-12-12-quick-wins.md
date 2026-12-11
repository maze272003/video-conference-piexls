# Quick Wins Pack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the four quick wins from the approved spec: busy-with-expiry, room live-call indicators, a reduced-motion setting, and an update banner backed by a build version stamp.

**Architecture:** All four features follow the repo's existing shapes — the authoritative Go world owns status timers and room-call counts and broadcasts them as state changes inside the existing `p`/`ac` messages; the React client renders what the server says; the version stamp rides the existing `hello` config and a localStorage comparison on the client. No new endpoints, no new background loops, no per-frame traffic.

**Tech Stack:** Go (stdlib, `coder/websocket`), SQLite (untouched), React 19 + TypeScript strict, PixiJS 8 (one gated animation), Playwright/CDP e2e harness in `e2e/`.

**Spec:** `docs/superpowers/specs/2026-12-12-quick-wins-design.md`

## Global Constraints

- Everything in English; every new user-visible string goes into `web/src/i18n.ts` (never inline).
- The server is authoritative: the client never self-flips status; it renders the server's truth.
- No per-frame sends: the expiry check and the `cc` counts ride existing tick-time broadcasts (`p`, `ac`) with the existing on-change discipline.
- No content in logs; status expiry state is memory-only on the server.
- Protocol changes change `web/src/net/protocol.ts`, `docs/protocol.md` and the world tests together (Tasks 1/4 cover the tests and docs land in Task 10; do not leave any of the three behind at the end).
- Effects return a cleanup or nothing (`scripts/lint-web.mjs` enforces it).
- Red-first: each task writes its failing check before the implementation.
- Work sequentially, after the *stabilize & secure* round has landed. Commit with explicit paths only (other sessions share this tree). Never `git add` broadly.
- On this Windows host: `go test -race` needs the MinGW cgo toolchain on PATH; `scripts/gauntlet.sh` needs bash. If unavailable, run the individual gates and say so in the status note.

---

### Task 1: Busy with expiry — server (Go)

**Files:**
- Modify: `server/internal/world/types.go` (Player struct)
- Modify: `server/internal/world/world.go` (ev struct, `SetStatus`, `handle` evStatus case, `doStatus`, World struct counter, `removePlayer`)
- Modify: `server/internal/world/wire.go` (`tick` hook, `sendHello` signature + `se`)
- Modify: `server/internal/world/world_test.go:534` (existing `sendHello` call site)
- Modify: `server/internal/httpapi/ws.go` (`inMsg`, `case "st"`)
- Create: `server/internal/world/status_expiry_test.go`

**Interfaces:**
- Consumes: existing harness idioms `newHarness(t)`, `h.add(id, role, x, y)`, `h.send(p, ev{...})`, `h.run(d)`, `h.now`, `drain(p)`, `frames(p)`, `h.consent(p, bool)` (see `presence_test.go`).
- Produces: `Conn.SetStatus(ctx context.Context, s string, mins int)`; `ev.m int` (minutes); wire: `st` gains optional `m` (1–240), `hello` gains optional `se` (whole seconds remaining, self only). Later tasks and the client rely on exactly these names.

- [ ] **Step 1: Write the failing tests**

Create `server/internal/world/status_expiry_test.go`:

```go
package world

import (
	"strings"
	"testing"
	"time"
)

func TestBusyExpiryFlipsBackToAvailable(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	b := h.add(2, "member", sx+200, sy)
	h.run(100 * time.Millisecond)
	drain(a)
	h.send(a, ev{kind: evStatus, s: StatusBusy, m: 30})
	h.run(100 * time.Millisecond)
	if got := frames(b); !strings.Contains(got, `"s":"busy"`) {
		t.Fatalf("the roster shows busy: %q", got)
	}
	h.run(31 * time.Minute)
	got := frames(b)
	if !strings.Contains(got, `"s":"available"`) {
		t.Fatalf("the expiry flips the player back to available: %q", got)
	}
	if a.Status != StatusAvailable || !a.statusUntil.IsZero() {
		t.Fatalf("the timer is cleared: status=%q until=%v", a.Status, a.statusUntil)
	}
}

func TestBusyWithInvalidMinutesIsPlainBusy(t *testing.T) {
	h := newHarness(t)
	bad := []int{0, -5, 241, 100000}
	for i, m := range bad {
		a := h.add(uint32(i+1), "member", sx, sy)
		h.send(a, ev{kind: evStatus, s: StatusBusy, m: m})
		h.run(100 * time.Millisecond)
		if a.Status != StatusBusy || !a.statusUntil.IsZero() {
			t.Fatalf("m=%d must be plain busy, got status=%q until=%v", m, a.Status, a.statusUntil)
		}
	}
}

func TestStatusChangeClearsTheExpiryAndHelloCarriesIt(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	h.run(100 * time.Millisecond)
	h.send(a, ev{kind: evStatus, s: StatusBusy, m: 20})
	h.run(100 * time.Millisecond)
	if a.statusUntil.IsZero() {
		t.Fatal("busy with minutes arms the timer")
	}
	h.send(a, ev{kind: evStatus, s: StatusBusy, m: 45}) // a new duration re-arms
	h.run(100 * time.Millisecond)
	if a.statusUntil.Before(h.now.Add(44 * time.Minute)) {
		t.Fatalf("a second duration re-arms the timer: %v", a.statusUntil)
	}
	h.send(a, ev{kind: evStatus, s: StatusAway}) // any different status clears it
	h.run(100 * time.Millisecond)
	if !a.statusUntil.IsZero() {
		t.Fatal("a different status clears the timer")
	}
	// hello carries the remaining whole seconds (self only)
	b := h.add(2, "member", sx+20, sy)
	h.send(b, ev{kind: evStatus, s: StatusBusy, m: 10})
	h.run(100 * time.Millisecond)
	h.w.sendHello(b, h.now)
	if got := frames(b); !strings.Contains(got, `"se":`) {
		t.Fatalf("hello carries the remaining seconds: %q", got)
	}
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd server; go test ./internal/world -run 'TestBusyExpiry|TestBusyWithInvalid|TestStatusChangeClears' -count=1`
Expected: FAIL — compile errors (`ev` has no field `m`, `Player` has no `statusUntil`, `sendHello` takes one argument).

- [ ] **Step 3: Implement the minimal server changes**

`server/internal/world/types.go` — in the `Player` struct, directly below `Status string` (line ~108):

```go
	Status      string
	statusUntil time.Time // pending busy expiry (zero = none); memory only, dropped on restart
```

`server/internal/world/world.go` — four edits:

1. `ev` struct (line ~95, next to `x, y int`): add

```go
	m       int // minutes for a busy expiry (0 = none)
```

2. `SetStatus` (line ~279):

```go
func (c *Conn) SetStatus(ctx context.Context, s string, mins int) {
	c.w.post(ctx, ev{kind: evStatus, p: c.P, gen: c.Gen, s: s, m: mins})
}
```

3. The `handle` evStatus case (line ~550): replace `w.doStatus(p, e.s)` with

```go
		w.doStatus(p, e.s, e.m, now)
```

4. Replace `doStatus` (line ~821) and add the two helpers right after it:

```go
func (w *World) doStatus(p *Player, s string, mins int, now time.Time) {
	switch s {
	case StatusAvailable, StatusBusy, StatusAway, StatusInvisible:
	default:
		return
	}
	dur := time.Duration(0)
	if s == StatusBusy && mins >= 1 && mins <= 240 {
		dur = time.Duration(mins) * time.Minute
	}
	if p.Status == s && dur == 0 {
		return // same status without a duration: a pending timer keeps running (a reconnect re-assert is a no-op)
	}
	if !p.statusUntil.IsZero() { // any visible change re-arms or clears the timer
		w.clearStatusExpiry(p)
	}
	prev := p.Status
	p.Status = s
	if dur > 0 {
		p.statusUntil = now.Add(dur)
		w.statusPend++
	}
	if s != StatusAvailable {
		w.leaveGroup(p) // busy/away/invisible never sit in automatic conversations
	}
	if s == StatusInvisible {
		w.hide(p)
	} else if prev == StatusInvisible {
		w.insertVisible(p)
		w.sendState(p, now)
	}
	w.rUpd[p.ID] = struct{}{}
}

func (w *World) clearStatusExpiry(p *Player) {
	if p.statusUntil.IsZero() {
		return
	}
	p.statusUntil = time.Time{}
	if w.statusPend > 0 {
		w.statusPend--
	}
}

// expireStatuses flips expired busy timers back to available. tick calls it only when a
// timer is pending (statusPend > 0): the common tick pays one integer compare and no
// allocation. The flip goes out through the regular roster path, like a manual change.
func (w *World) expireStatuses(now time.Time) {
	for _, p := range w.list {
		if p.statusUntil.IsZero() || p.statusUntil.After(now) {
			continue
		}
		w.clearStatusExpiry(p)
		p.Status = StatusAvailable
		w.rUpd[p.ID] = struct{}{}
	}
}
```

5. `World` struct (near `countsAt`, line ~151): add

```go
	statusPend int // players with a pending busy expiry; tick skips the expiry pass when it is 0
```

6. `removePlayer` (line ~726): make its first line

```go
	w.clearStatusExpiry(p)
```

`server/internal/world/wire.go` — three edits:

1. In `tick` (line ~352), directly before `w.flushRoster()`:

```go
	if w.statusPend > 0 {
		w.expireStatuses(now)
	}
	w.flushRoster()
```

2. `sendHello` gains the clock and the remaining seconds. Change the signature (line ~120) to `func (w *World) sendHello(p *Player, now time.Time) {` and replace the status block (lines ~130–132) with:

```go
	b = append(b, `,"status":"`...)
	b = append(b, p.Status...)
	b = append(b, '"')
	if !p.statusUntil.IsZero() {
		if secs := int64(p.statusUntil.Sub(now).Seconds()); secs > 0 {
			b = append(b, `,"se":`...)
			b = strconv.AppendInt(b, secs, 10)
		}
	}
```

3. Update its only call site, `doJoin` (world.go line ~647): `w.sendHello(p)` → `w.sendHello(p, now)`.

`server/internal/world/world_test.go` line ~534: `h.w.sendHello(b2)` → `h.w.sendHello(b2, h.now)`.

`server/internal/httpapi/ws.go` — two edits:

1. `inMsg` (line ~29, after `N`): add

```go
	M     int    `json:"m"`
```

2. `case "st"` (line ~239-240):

```go
		case "st":
			conn.SetStatus(ctx, m.V, m.M)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd server; go test ./internal/world -count=1`
Expected: PASS — the whole world package, including the pre-existing tests (they cover reconnect re-assert semantics via `doStatus`'s early return).

- [ ] **Step 5: Vet and commit**

Run: `cd server; go vet ./... && gofmt -l internal` (expected: no output from gofmt)

```bash
git add server/internal/world/types.go server/internal/world/world.go server/internal/world/wire.go server/internal/world/world_test.go server/internal/world/status_expiry_test.go server/internal/httpapi/ws.go
git commit -m "world: busy with a server-side expiry (st m, hello se)"
```

---

### Task 2: Busy with expiry — client menu and countdown

**Files:**
- Modify: `web/src/store.ts` (State: `statusUntil`)
- Modify: `web/src/session.ts` (`setStatus`, hello case, roster case)
- Modify: `web/src/ui/StatusMenu.tsx`
- Modify: `web/src/i18n.ts` (new keys)
- Modify: `web/src/net/protocol.ts` (Hello: `se?`)

**Interfaces:**
- Consumes: wire `st {v, m?}` and `hello {status, se?}` from Task 1.
- Produces: `session.setStatus(s: Status, mins?: number)`; store field `statusUntil: number | null` (epoch ms). Task 3's e2e reads `window.__tilework.state.status` and the chip text.

- [ ] **Step 1: Write the failing e2e check (the red check this task satisfies)**

Create `e2e/scenarios/quick-wins.mjs` (it grows in later tasks; every check here must fail now):

```js
// Quick-wins pack: busy expiry, room live marker, reduced motion, update banner.
// One scenario per feature group, driven through the real controls.
import { check, summary, resetChecks, launch, waitFor, APP } from "../lib.mjs";

const join = async (page, name) => {
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("input", { timeout: 15000 });
  await page.type("input", name);
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: `${name} in the office` });
  await new Promise((r) => setTimeout(r, 800));
};

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const c = await browser.createBrowserContext();
    const page = await c.newPage();
    await join(page, "BusyProbe");

    // F1: custom busy through the real status menu
    await page.click(".status-menu > .btn");
    await page.fill("#status-menu .busy-form input", "1");
    await page.click("#status-menu .busy-form button[type=submit]");
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.status === "busy"), { timeout: 10000, what: "busy set" });
    const chip = await page.evaluate(() => document.querySelector(".status-menu > .btn")?.textContent ?? "");
    check("the chip shows the busy countdown", chip.includes("Busy · "), chip);

    await waitFor(() => page.evaluate(() => window.__tilework?.state?.status === "available"), { timeout: 90000, what: "busy expiry flips to available" });
    check("after the minute the server flips the player back", true, "");

    await page.close(); await c.close();
  } finally {
    try { await browser.close(); } catch { /* teardown */ }
  }
  return summary();
}
```

Register it in `e2e/run.mjs` line 29 `all` list (add `"quick-wins"` after `"offices"`).

- [ ] **Step 2: Run it to verify it fails**

Run: `cd e2e; node run.mjs quick-wins`
Expected: FAIL — no `.busy-form`, no countdown, no expiry.

- [ ] **Step 3: Implement the client**

`web/src/net/protocol.ts` — in `Hello` (line ~70), extend the status/cfg shape:

```ts
  status: Status;
  /** whole seconds left on the sender's own busy timer (absent when none) */
  se?: number;
```

and in `cfg` add `se` is NOT there — `ver` arrives in Task 8; nothing else changes here yet.

`web/src/store.ts` — add to the `State` interface (near `status: string`, line ~259 area) and to `initial`:

```ts
  status: string;
  statusUntil: number | null; // own busy-timer end (epoch ms), display only — the server decides
```

```ts
  status: "available",
  statusUntil: null,
```

`web/src/session.ts` — three edits:

1. hello case (line ~120): extend the setState with the timer seed:

```ts
        setState({ meId: m.you, role: m.role, mapEdit: m.mapEdit === true, status: m.status, statusUntil: typeof m.se === "number" && m.se > 0 ? Date.now() + m.se * 1000 : null, office: m.office, mediaAvailable: m.cfg.media, recAvailable: m.cfg.rec === true, roster, phase: "play", locked: m.cfg.lk ?? [], rec: null });
```

2. roster case (line ~146): clear the timer when the server flips us:

```ts
        if (me && me.s !== "offline" && me.s !== getState().status) setState({ status: me.s as Status, statusUntil: me.s === "available" ? null : getState().statusUntil });
```

3. `setStatus` (line ~271):

```ts
  setStatus(s: Status, mins?: number) {
    setState({ status: s, ...(s === "busy" && mins ? { statusUntil: Date.now() + mins * 60000 } : s !== "busy" ? { statusUntil: null } : {}) });
    this.socket?.send({ t: "st", v: s, ...(mins ? { m: mins } : {}) });
  }
```

If the `Socket.send` parameter type rejects `m`, add `m?: number` to the `st` shape in `web/src/net/` (follow the file's existing message typing; `tsc --noEmit` will point at it).

`web/src/i18n.ts` — add to the `en` dictionary:

```ts
  "status.busyFor": "Busy for {m} min",
  "status.custom": "Minutes (1-240)",
  "status.busyGo": "Busy",
  "status.busyIn": "Busy · {m} min",
  "status.busySoon": "Busy · <1 min",
```

`web/src/ui/StatusMenu.tsx` — full replacement (adds the duration rows, the custom form, and the countdown chip; both the drawer and popover variants share `BusyRow`):

```tsx
import { useEffect, useRef, useState } from "react";
import { session } from "../session";
import { useStore } from "../store";
import { t, type Key } from "../i18n";
import type { Status } from "../net/protocol";
import { StatusDot } from "./StatusDot";

const OPTIONS: Status[] = ["available", "busy", "away", "invisible"];
const BUSY_MINUTES = [15, 30, 60];

/** Busy-duration rows + a custom 1-240 input, shared by the popover and the drawer. */
function BusyRow({ onPicked }: { onPicked: () => void }) {
  const [custom, setCustom] = useState("");
  const submit = () => {
    const m = Math.round(Number(custom));
    if (!(m >= 1 && m <= 240)) return;
    session.setStatus("busy", m);
    setCustom("");
    onPicked();
  };
  return (
    <>
      {BUSY_MINUTES.map((m) => (
        <li key={m}>
          <button aria-pressed={false} onClick={() => { session.setStatus("busy", m); onPicked(); }}>
            <StatusDot status="busy" />
            {t("status.busyFor", { m })}
          </button>
        </li>
      ))}
      <li>
        <form className="note-form busy-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input value={custom} inputMode="numeric" maxLength={3} placeholder={t("status.custom")} aria-label={t("status.custom")}
            onChange={(e) => setCustom(e.target.value.replace(/[^0-9]/g, ""))} />
          <button className="btn" type="submit">{t("status.busyGo")}</button>
        </form>
      </li>
    </>
  );
}

export function StatusMenu({ drawer }: { drawer?: boolean }) {
  const status = useStore((s) => s.status);
  const statusUntil = useStore((s) => s.statusUntil);
  const myNote = useStore((s) => s.roster.get(s.meId)?.m ?? "");
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [now, setNow] = useState(Date.now());
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!statusUntil) return;
    const iv = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(iv);
  }, [statusUntil]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (root.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    const modalOpen = () => setOpen(false);
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("tilework:modal-open", modalOpen);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
      window.removeEventListener("tilework:modal-open", modalOpen);
    };
  }, [open]);
  const busyLeft = status === "busy" && statusUntil ? Math.max(0, Math.ceil((statusUntil - now) / 60000)) : null;
  const label = busyLeft !== null
    ? (busyLeft >= 1 ? t("status.busyIn", { m: busyLeft }) : t("status.busySoon"))
    : t(("status." + status) as Key);
  if (drawer) {
    return (
      <div className="status-menu drawer-status">
        <ul className="menu" id="status-menu-drawer">
          {OPTIONS.map((o) => (
            <li key={o}>
              <button aria-pressed={o === status} onClick={() => session.setStatus(o)}>
                <StatusDot status={o} />
                {t(("status." + o) as Key)}
              </button>
            </li>
          ))}
          <BusyRow onPicked={() => {}} />
          <li>
            <form className="note-form" onSubmit={(e) => { e.preventDefault(); session.note(note.trim()); setNote(""); }}>
              <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} placeholder={t("note.placeholder")} aria-label={t("note.label")} />
              <button className="btn" type="submit">{t("note.save")}</button>
              {myNote && <button className="btn" type="button" onClick={() => { session.note(""); setNote(""); }}>{t("note.clear")}</button>}
            </form>
          </li>
        </ul>
      </div>
    );
  }
  return (
    <div className="status-menu" ref={root}>
      <button ref={trigger} className="btn" aria-expanded={open} aria-controls="status-menu" onClick={() => { setNote(myNote); setOpen(!open); }} title={myNote || undefined}>
        <StatusDot status={status} />
        {label}
      </button>
      {open && (
        <ul className="menu" id="status-menu">
          {OPTIONS.map((o) => (
            <li key={o}>
              <button aria-pressed={o === status} onClick={() => { session.setStatus(o); setOpen(false); }}>
                <StatusDot status={o} />
                {t(("status." + o) as Key)}
              </button>
            </li>
          ))}
          <BusyRow onPicked={() => setOpen(false)} />
          <li>
            <form className="note-form" onSubmit={(e) => { e.preventDefault(); session.note(note.trim()); setOpen(false); }}>
              <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} placeholder={t("note.placeholder")} aria-label={t("note.label")} />
              <button className="btn" type="submit">{t("note.save")}</button>
              {myNote && <button className="btn" type="button" onClick={() => { session.note(""); setNote(""); setOpen(false); }}>{t("note.clear")}</button>}
            </form>
          </li>
        </ul>
      )}
    </div>
  );
}
```

Note: `t()` supports `{name}` interpolation (see `"spot.speaker"`), so `{m}` works the same way — verify `t`'s signature in `web/src/i18n.ts` and pass `{ m }` the same way existing call sites pass `{ name }`.

- [ ] **Step 4: Typecheck and run the e2e check**

Run: `cd web; pnpm exec tsc --noEmit` (expected: clean)
Run: `cd e2e; node run.mjs quick-wins`
Expected: PASS (~75 s: the scenario waits out the 1-minute expiry).

- [ ] **Step 5: Commit**

```bash
git add web/src/store.ts web/src/session.ts web/src/ui/StatusMenu.tsx web/src/i18n.ts web/src/net/protocol.ts e2e/scenarios/quick-wins.mjs e2e/run.mjs
git commit -m "web: busy durations in the status menu with a countdown chip"
```

---

### Task 3: Room live-call counts — server (Go)

**Files:**
- Modify: `server/internal/world/world.go` (World struct: `callCounts`, `lastCallCounts`)
- Modify: `server/internal/world/presence.go` (`publishCounts`, `countsMsg`)
- Create: `server/internal/world/callcounts_test.go`
- Modify: `docs/protocol.md` (`ac` row — gains `cc`; may be committed here or in Task 10, but the wording below is final)

**Interfaces:**
- Consumes: `w.groups` (`g.isRoom`, `g.area`, `g.members`), the harness `h.consent(p, bool)`.
- Produces: wire `ac` gains `cc` (same length/order as `c`); `World.lastCallCounts []int`. Task 4 reads it.

- [ ] **Step 1: Write the failing test**

Create `server/internal/world/callcounts_test.go`:

```go
package world

import (
	"strings"
	"testing"
	"time"
)

// The starter map's rooms: Aurora sits at tiles 46-56 x 5, the social area at 20 x 28
// (the same fixtures recording_test.go uses).
func TestRoomCallCountsArePublished(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", 46*16+8, 5*16+8) // Aurora
	b := h.add(2, "member", 56*16+8, 5*16+8)
	out := h.add(3, "member", 20*16, 28*16) // social area, not in the room
	for _, p := range []*Player{a, b} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	aurora, social := -1, -1
	for i, ar := range h.w.m.Map.Areas {
		switch ar.ID {
		case "aurora":
			aurora = i
		case "social":
			social = i
		}
	}
	if aurora < 0 || social < 0 {
		t.Fatalf("the starter map has aurora and social: %d %d", aurora, social)
	}
	h.run(2500 * time.Millisecond)
	got := frames(out)
	if !strings.Contains(got, `"cc":[`) {
		t.Fatalf("ac carries cc: %q", got)
	}
	if h.w.lastCallCounts[aurora] != 2 {
		t.Fatalf("two members of the aurora call, got %v", h.w.lastCallCounts)
	}
	if h.w.lastCallCounts[social] != 0 {
		t.Fatalf("an outsider's area has no call count: %v", h.w.lastCallCounts)
	}
	// busy leaves the group: the next changed counts pass drops her
	h.send(b, ev{kind: evStatus, s: StatusBusy})
	h.run(2500 * time.Millisecond)
	if h.w.lastCallCounts[aurora] != 1 {
		t.Fatalf("leaving the call updates cc: %v", h.w.lastCallCounts)
	}
}

func TestOpenFloorCallsAreNotAttributed(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", 20*16, 28*16)     // social, adjacent
	b := h.add(2, "member", 20*16+10, 28*16+5) // social, within join radius
	for _, p := range []*Player{a, b} {
		h.consent(p, true)
	}
	h.run(3 * time.Second)
	social := -1
	for i, ar := range h.w.m.Map.Areas {
		if ar.ID == "social" {
			social = i
		}
	}
	open := false
	for _, g := range h.w.groups {
		if !g.isRoom && len(g.members) >= 2 {
			open = true
		}
	}
	if !open {
		t.Fatal("precondition: an open-floor group formed")
	}
	h.run(2500 * time.Millisecond)
	if h.w.lastCallCounts[social] != 0 {
		t.Fatalf("open-floor calls are not attributed to any area: %v", h.w.lastCallCounts)
	}
}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd server; go test ./internal/world -run 'TestRoomCallCounts|TestOpenFloorCalls' -count=1`
Expected: FAIL — `lastCallCounts` does not exist (compile error).

- [ ] **Step 3: Implement**

`server/internal/world/world.go` — next to the counts scratch (line ~149-151):

```go
	counts        []int     // scratch for publishCounts
	lastCounts    []int     // last published head count per area
	countsAt      time.Time // last head-count pass
	callCounts    []int     // scratch for the room-call counts (cc)
	lastCallCounts []int    // last published live-call count per area
```

`server/internal/world/presence.go` — extend `publishCounts` (after the `cur` loop, before the `same` check) and the comparison, then `countsMsg`:

```go
	if cap(w.callCounts) < n {
		w.callCounts = make([]int, n)
	}
	calls := w.callCounts[:n]
	clear(calls)
	// Only room groups anchor a call to an area (meeting rooms, private offices).
	// Open-floor proximity calls are attributed to nothing: the group's members may
	// straddle areas, and guessing a majority would lie on the minimap.
	for _, g := range w.groups {
		if g.isRoom && g.area >= 0 && g.area < n {
			calls[g.area] += len(g.members)
		}
	}
	same := len(w.lastCounts) == n && len(w.lastCallCounts) == n
	for i := 0; same && i < n; i++ {
		same = w.lastCounts[i] == cur[i] && w.lastCallCounts[i] == calls[i]
	}
	if same {
		return
	}
	w.lastCounts = append(w.lastCounts[:0], cur...)
	w.lastCallCounts = append(w.lastCallCounts[:0], calls...)
```

and in `countsMsg` (line ~94), before the closing bracket:

```go
func (w *World) countsMsg() []byte {
	b := []byte(`{"t":"ac","c":[`)
	for i, c := range w.lastCounts {
		if i > 0 {
			b = append(b, ',')
		}
		b = strconv.AppendInt(b, int64(c), 10)
	}
	b = append(b, `],"cc":[`...)
	for i, c := range w.lastCallCounts {
		if i > 0 {
			b = append(b, ',')
		}
		b = strconv.AppendInt(b, int64(c), 10)
	}
	return append(b, ']', '}')
}
```

The computation reads conversation membership the proximity pass already maintains and runs inside the existing ≤2 s on-change pass — no new iteration pattern, no allocation when nothing changed.

`docs/protocol.md` — update the `ac` row in the server-to-client table to:

```markdown
| `ac` | `c` [count per area], `cc` [live-call count per area] | visible people per map area, in map order, and how many of them are in that area's room-group conversation (meeting rooms and private offices only; open-floor calls and the spotlight are never attributed); sent with `hello` and then at most every 2 s when either count changes |
```

- [ ] **Step 4: Run the tests**

Run: `cd server; go test ./internal/world -count=1 && go vet ./...`
Expected: PASS (including `TestAreaHeadCountsArePublishedOnChangeOnly` — the same-check now compares both arrays, so "no change" still holds).

- [ ] **Step 5: Commit**

```bash
git add server/internal/world/world.go server/internal/world/presence.go server/internal/world/callcounts_test.go docs/protocol.md
git commit -m "world: room-group live-call counts in the ac broadcast (cc)"
```

---

### Task 4: Room live-call marker — client

**Files:**
- Modify: `web/src/net/protocol.ts` (`AreaCounts` gains `cc?`)
- Modify: `web/src/store.ts` (`areaCallCounts`)
- Modify: `web/src/session.ts` (`case "ac"`)
- Modify: `web/src/ui/OfficeSidebar.tsx` (`CurrentOffice` marker)
- Modify: `web/src/i18n.ts` (`room.live`)
- Modify: `e2e/scenarios/quick-wins.mjs` (two-player room check)

**Interfaces:**
- Consumes: wire `ac {c, cc}` from Task 3.
- Produces: store field `areaCallCounts: number[]`.

- [ ] **Step 1: Extend the e2e scenario (red)**

Append to `e2e/scenarios/quick-wins.mjs` inside `run`, before the teardown (after the F1 checks):

```js
    // F2: two people in Aurora with consent share a call; the room row shows the live marker
    const c2 = await browser.createBrowserContext();
    const page2 = await c2.newPage();
    await join(page2, "LiveProbe");
    for (const p of [page, page2]) {
      await p.evaluate(() => window.__tilework.session.setConsent(true));
    }
    const walkToArea = async (pg, area) => {
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 0]]) {
        await pg.evaluate(([dx, dy]) => window.__tilework.view.setDirection(dx, dy), [dx, dy]);
        const arrived = await pg.waitForFunction(
          (a) => window.__tilework?.state?.currentArea === a, area, { timeout: 12000 },
        ).then(() => true).catch(() => false);
        await pg.evaluate(() => window.__tilework.view.setDirection(0, 0));
        if (arrived) return true;
      }
      return false;
    };
    check("both walkers reach Aurora", await walkToArea(page, "Aurora") && await walkToArea(page2, "Aurora"), "");
    await waitFor(() => page.evaluate(() => !!window.__tilework?.state?.conv), { timeout: 20000, what: "room call forms" });
    const live = await page.evaluate(() =>
      [...document.querySelectorAll(".sb-item .mb-meta")].some((el) => el.textContent?.includes("call live")));
    check("the room row shows the live-call marker", live, "");
```

and after it (leaving clears the marker):

```js
    await page2.evaluate(() => window.__tilework.session.setStatus("busy"));
    await waitFor(() => page.evaluate(() => !window.__tilework?.state?.conv), { timeout: 20000, what: "call ends" });
    const liveGone = await page.evaluate(() =>
      ![...document.querySelectorAll(".sb-item .mb-meta")].some((el) => el.textContent?.includes("call live")));
    check("the marker clears when the call ends", liveGone, "");
    await page2.close(); await c2.close();
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd e2e; node run.mjs quick-wins`
Expected: FAIL on the two new checks (no `cc` on the wire → no marker).

- [ ] **Step 3: Implement the client**

`web/src/net/protocol.ts` (line ~120):

```ts
export interface AreaCounts { t: "ac"; c: number[]; cc?: number[] }
```

`web/src/store.ts` — State + `initial` (next to `areaCounts: []`, line ~288):

```ts
  areaCallCounts: [],
```

`web/src/session.ts` (line ~196):

```ts
      case "ac": setState({ areaCounts: m.c, areaCallCounts: m.cc ?? [] }); break;
```

`web/src/ui/OfficeSidebar.tsx` — in `CurrentOffice` (line ~64-109): subscribe and render the marker.

Add below the `areaCounts` line (line ~67):

```ts
  const areaCallCounts = useStore((s) => s.areaCallCounts);
```

Inside the `liveRooms.map` body (after `const count = ...`, line ~76):

```ts
          const live = (areaCallCounts[index] ?? 0) > 0;
```

and in the button's `aria-label` (line ~83) plus the `.mb-meta` span (lines ~95-98):

```tsx
                aria-label={(locked || live)
                  ? `${a.name} — ${locked ? t("room.locked") : ""}${locked && live ? " — " : ""}${live ? t("room.live") : ""}`.replace(/ — $/, "")
                  : a.name}
```

```tsx
                  <span className="mb-meta">
                    {count > 0 ? t("room.occupancy", { n: count }) : t("sidebar.empty")}
                    {live ? <>{" · "}<CamIcon size={16} aria-hidden="true" /><span className="sr-only">{t("room.live")}</span></> : null}
                    {locked ? <>{" · "}<LockIcon size={16} /></> : null}
                  </span>
```

Import `CamIcon` from `./Icons` (it exists; check the import list at the top of the file and add it). If the file has no `.sr-only` utility class, render the marker as plain text instead — the accessible name then comes from the `aria-label` above, and the meta line shows `{live ? " · " + t("room.live") : null}` with no extra span. Pick one variant and keep the accessible name complete either way.

`web/src/i18n.ts`:

```ts
  "room.live": "call live",
```

- [ ] **Step 4: Typecheck and run the scenario**

Run: `cd web; pnpm exec tsc --noEmit` (clean) then `cd e2e; node run.mjs quick-wins`
Expected: PASS, all checks.

- [ ] **Step 5: Commit**

```bash
git add web/src/net/protocol.ts web/src/store.ts web/src/session.ts web/src/ui/OfficeSidebar.tsx web/src/i18n.ts e2e/scenarios/quick-wins.mjs
git commit -m "web: live-call marker on room rows from the ac cc counts"
```

---

### Task 5: Reduced motion

**Files:**
- Modify: `web/src/store.ts` (`Settings.reducedMotion`)
- Create: `web/src/ui/MotionSync.tsx`
- Modify: `web/src/ui/App.tsx` (render `<MotionSync />`)
- Modify: `web/src/ui/SettingsDialog.tsx` (motion select)
- Modify: `web/src/styles.css` (`[data-motion="reduced"]` block; fold the two `prefers-reduced-motion` one-offs)
- Modify: `web/src/game/WorldView.ts` (dance + emote float gates)
- Modify: `web/src/i18n.ts` (settings keys)
- Create: `web/test/motion.test.ts`

**Interfaces:**
- Produces: `Settings.reducedMotion: "auto" | "on" | "off"`; `resolveMotion(pref, prefers): boolean` (unit-tested); `document.documentElement.dataset.motion = "reduced" | "full"`.

- [ ] **Step 1: Write the failing unit test**

Create `web/test/motion.test.ts`:

```ts
// Motion preference resolution. Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveMotion } from "../src/ui/motion.ts";

test("auto follows the media query, on/off override it", () => {
  assert.equal(resolveMotion("auto", true), true);
  assert.equal(resolveMotion("auto", false), false);
  assert.equal(resolveMotion("on", false), true);
  assert.equal(resolveMotion("off", true), false);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test web/test`
Expected: FAIL — `../src/ui/motion.ts` does not exist.

- [ ] **Step 3: Implement**

Create `web/src/ui/motion.ts` (pure core, no DOM):

```ts
// Motion preference: the setting wins over the media query; "auto" follows the OS.
export type MotionPref = "auto" | "on" | "off";

export function resolveMotion(pref: MotionPref | undefined, prefers: boolean): boolean {
  if (pref === "on") return true;
  if (pref === "off") return false;
  return prefers; // "auto" or unset
}
```

Create `web/src/ui/MotionSync.tsx`:

```tsx
import { useEffect } from "react";
import { useStore } from "../store";
import { resolveMotion } from "./motion";

/** Applies data-motion="reduced"|"full" on <html> from the setting (auto = prefers-reduced-motion).
 *  CSS keys the reduced-motion block on the attribute; PixiJS reads the attribute for the dance. */
export function MotionSync() {
  const pref = useStore((s) => s.settings.reducedMotion ?? "auto");
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      document.documentElement.dataset.motion = resolveMotion(pref, mq.matches) ? "reduced" : "full";
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [pref]);
  return null;
}
```

`web/src/ui/App.tsx` — render `<MotionSync />` once, inside the outermost returned element (next to the other providers/overlays; the component renders nothing):

```tsx
<MotionSync />
```

`web/src/store.ts` — `Settings` interface (near `highContrast?: boolean`, line ~35):

```ts
  reducedMotion?: "auto" | "on" | "off";
```

and in the `load<Settings>` initializer (line ~268) add `reducedMotion: "auto"` to the defaults object.

`web/src/ui/SettingsDialog.tsx` — a new section before the account section (line ~90), following the dialog's existing row markup:

```tsx
          <h3>{t("settings.sec.access")}</h3>
          <div className="set-row">
            <label htmlFor="motion-select">{t("settings.motion")}</label>
            <select id="motion-select" value={s.reducedMotion ?? "auto"}
              onChange={(e) => saveSettings({ reducedMotion: e.target.value as "auto" | "on" | "off" })}>
              <option value="auto">{t("settings.motionAuto")}</option>
              <option value="on">{t("settings.motionOn")}</option>
              <option value="off">{t("settings.motionOff")}</option>
            </select>
          </div>
```

Match the surrounding row markup if it differs (read the neighbouring rows first); keep the label associated with the select via `htmlFor`/`id` so the a11y scenario stays at zero violations.

`web/src/i18n.ts`:

```ts
  "settings.sec.access": "Accessibility",
  "settings.motion": "Reduced motion",
  "settings.motionAuto": "Automatic (follow my system)",
  "settings.motionOn": "Reduce motion",
  "settings.motionOff": "Full motion",
```

`web/src/styles.css` — add the block near the top utilities and DELETE the two one-off lines (line ~166 and ~334, `@media (prefers-reduced-motion: reduce) { .rec-dot ... }` / `{ .rec ... }`) so there is one mechanism:

```css
/* Reduced motion: [data-motion="reduced"] on <html> is applied by ui/MotionSync.tsx from the
   settings' reducedMotion preference (auto = prefers-reduced-motion). Essential feedback
   (focus rings, walk cycles, hit states) is never disabled by this. */
[data-motion="reduced"] *,
[data-motion="reduced"] *::before,
[data-motion="reduced"] *::after {
  animation-duration: 0.01ms !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0.01ms !important;
  scroll-behavior: auto !important;
}
```

`web/src/game/WorldView.ts` — two gates:

1. Import at the top: `import { resolveMotion } from "../ui/motion";` plus `import { getState } from "../store";` (getState is likely already imported — check).
2. At the dance assignment (line ~552):

```ts
      const prefers = resolveMotion(getState().settings.reducedMotion, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      if (e) e.danceUntil = prefers ? 0 : performance.now() + 2400;
```

3. For the emote bubble float: find where the emote `Text` offset animates per frame (search `emotes` in the file's update loop) and multiply the amplitude by `prefers ? 0 : 1`, computing `prefers` the same way once per frame (hoist the `resolveMotion` call into a small module-level helper in WorldView if both sites need it):

```ts
function motionReduced(): boolean {
  return resolveMotion(getState().settings.reducedMotion, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}
```

The walk cycle stays untouched: it is functional information.

- [ ] **Step 4: Run unit + typecheck + the e2e checks**

Add to `e2e/scenarios/quick-wins.mjs`, after the F2 block (before teardown):

```js
    // F3: reduced motion — attribute follows setting + media query; a toast has zero animation
    await page.emulateMedia({ reducedMotion: "reduce" });
    await waitFor(() => page.evaluate(() => document.documentElement.dataset.motion === "reduced"), { timeout: 5000, what: "auto reduced" });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.click(".status-menu > .btn"); // open the popover so nothing else owns the pointer
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.__tilework.session.setEco?.(false));
    const setMotion = async (value) => {
      await page.evaluate((v) => {
        const raw = localStorage.getItem("tilework.settings");
        const s = raw ? JSON.parse(raw) : {};
        s.reducedMotion = v;
        localStorage.setItem("tilework.settings", JSON.stringify(s));
      }, value);
    };
    await setMotion("off");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "reload" });
    check("the off override restores full motion", await page.evaluate(() => document.documentElement.dataset.motion === "full"), "");
    await setMotion("on");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "reload 2" });
    await page.evaluate(() => { window.__tilework.session.emote(1); });
    await waitFor(() => page.evaluate(() => !!document.querySelector(".toast")), { timeout: 10000, what: "a toast is up" });
    const dur = await page.evaluate(() => getComputedStyle(document.querySelector(".toast")).animationDuration);
    check("a reduced-motion toast has zero animation", dur === "0.01ms" || dur === "0s", dur);
    check("the reduced attribute is set", await page.evaluate(() => document.documentElement.dataset.motion === "reduced"), "");
```

(The emote triggers the toast that shows above the avatar; if the toast selector differs at runtime, read the actual class from `store.ts`'s `toast()` helper and use it — the assertion is the computed `animation-duration` on that element.)

Run: `node --test web/test` (PASS) → `cd web; pnpm exec tsc --noEmit` (clean) → `cd e2e; node run.mjs quick-wins` (PASS).

- [ ] **Step 5: Commit**

```bash
git add web/src/store.ts web/src/ui/motion.ts web/src/ui/MotionSync.tsx web/src/ui/App.tsx web/src/ui/SettingsDialog.tsx web/src/styles.css web/src/game/WorldView.ts web/src/i18n.ts web/test/motion.test.ts e2e/scenarios/quick-wins.mjs
git commit -m "web: reduced-motion setting (data-motion attribute, CSS block, gated dance)"
```

---

### Task 6: Version stamp and update banner

**Files:**
- Modify: `server/internal/config/config.go` (package `Version` var, Config field, env override)
- Modify: `server/internal/httpapi/server.go` (set `w.Ver`, next to `RecEnabled`, line ~290)
- Modify: `server/internal/world/world.go` (World struct: `Ver string`)
- Modify: `server/internal/world/wire.go` (hello `cfg.ver`)
- Modify: `deploy/Dockerfile` (ARG + ldflags)
- Modify: `e2e/run.mjs` (spawn env `TILEWORK_VERSION`)
- Create: `web/src/ui/updateBanner.ts`
- Modify: `web/src/store.ts` (`updateAvailable`), `web/src/session.ts` (version handling), `web/src/ui/OfficeScreen.tsx` (banner markup), `web/src/styles.css` (`.update-banner`), `web/src/i18n.ts`
- Create: `web/test/updateBanner.test.ts`
- Create: `docs/decisions/<next-number>-build-version-stamp.md` (check `ls docs/decisions` and take the next free number)

**Interfaces:**
- Produces: `hello.cfg.ver?: string` (omitted when unset/dev); `session.dismissUpdate()`; store `updateAvailable: boolean`; pure `onUpdateSeen(stored, ver): "store" | "banner" | "none"`.

- [ ] **Step 1: Write the failing unit test**

Create `web/test/updateBanner.test.ts`:

```ts
// Update-banner decision core. Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { onUpdateSeen } from "../src/ui/updateBanner.ts";

test("first sight stores silently; a change banners; same or dev does nothing", () => {
  assert.equal(onUpdateSeen(null, "abc"), "store");
  assert.equal(onUpdateSeen("abc", "abc"), "none");
  assert.equal(onUpdateSeen("abc", "def"), "banner");
  assert.equal(onUpdateSeen(null, undefined), "none");
  assert.equal(onUpdateSeen("abc", undefined), "none");
  assert.equal(onUpdateSeen("abc", "dev"), "none"); // source runs never banner
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test web/test`
Expected: FAIL — `updateBanner.ts` missing.

- [ ] **Step 3: Implement server side**

`server/internal/config/config.go` — above `type Config struct`:

```go
// Version is the build stamp (git short commit) injected with -ldflags -X at build time.
// "dev" (source builds) and "" are omitted from the client's hello, so they never banner.
var Version = "dev"
```

Add to the `Config` struct (near `MetricsToken`):

```go
	// Version is the build stamp advertised in the hello config; the client compares it
	// with the last one it saw to show an update banner. Overridable for tests.
	Version string
```

and in `Load()` (near the `MetricsToken:` line ~170):

```go
		Version: func() string {
			if v := env("TILEWORK_VERSION", ""); v != "" {
				return v
			}
			return Version
		}(),
```

`server/internal/world/world.go` — `World` struct (near `RecEnabled`, line ~147):

```go
	// Ver is the build stamp advertised in the hello cfg ("" or "dev" = omitted).
	Ver string
```

`server/internal/world/wire.go` — in `sendHello`'s cfg block, right after the `"rec"` bool (line ~143-144):

```go
	if w.Ver != "" && w.Ver != "dev" {
		b = append(b, `,"ver":`...)
		vb, _ := json.Marshal(w.Ver)
		b = append(b, vb...)
	}
```

`server/internal/httpapi/server.go` (line ~290, next to `w.RecEnabled = ...`):

```go
	w.Ver = s.cfg.Version
```

`deploy/Dockerfile` — in the server stage, after the `ARG TARGETARCH` line:

```dockerfile
# Build stamp: pass --build-arg TILEWORK_VERSION=$(git rev-parse --short HEAD). Empty keeps it off the wire.
ARG TILEWORK_VERSION=
```

and extend the build ldflags (line ~28):

```dockerfile
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w -X tilework/internal/config.Version=${TILEWORK_VERSION}" -o /out/tilework ./cmd/tilework \
 && mkdir /data
```

`e2e/run.mjs` — line ~64, add to the spawn env object:

```js
    env: { ...process.env, TILEWORK_ENV: "dev", TILEWORK_VERSION: "e2e", TILEWORK_ADDR: `127.0.0.1:${PORT}`, TILEWORK_DB: path.join(dir, "e2e.db"), TILEWORK_STATIC_DIR: path.join(root, "web/dist"),
```

`docs/decisions/<next-number>-build-version-stamp.md` — a short record: context (self-hosters have no update signal), decision (ldflags stamp + `cfg.ver`, client-side localStorage comparison, never auto-reload, banner deferred while a conversation is live), consequences (Docker ARG, env override for tests/e2e, dev/source runs omitted).

- [ ] **Step 4: Implement client side**

Create `web/src/ui/updateBanner.ts`:

```ts
// Update-banner decision core: compare the hello's cfg.ver with the last acknowledged one.
// "dev"/absent versions are source runs and never banner; the banner defers while a
// conversation is live (the session decides when to show it) and never reloads by itself.
export function onUpdateSeen(stored: string | null, ver: string | undefined): "store" | "banner" | "none" {
  if (!ver || ver === "dev") return "none";
  if (stored === ver) return "none";
  if (!stored) return "store";
  return "banner";
}
```

`web/src/store.ts` — State + `initial` (near `announcement: null`, line ~289):

```ts
  updateAvailable: false,
```

`web/src/session.ts` — in the hello case, after the existing `setState` (line ~120):

```ts
        this.handleVersion(m.cfg.ver);
```

In the `conv` `op === "leave"` branch (line ~263-267), before `view.setInConversation(...)`:

```ts
      if (this.pendingVer) setState({ updateAvailable: true }); // the call ended: show the deferred banner
```

New members + methods on the session class (next to `setStatus`):

```ts
  private pendingVer: string | null = null;

  private handleVersion(ver?: string) {
    let stored: string | null = null;
    try { stored = localStorage.getItem("tilework.ver"); } catch { /* private mode */ }
    switch (onUpdateSeen(stored, ver)) {
      case "store":
        try { localStorage.setItem("tilework.ver", ver!); } catch { /* private mode */ }
        break;
      case "banner":
        this.pendingVer = ver ?? null;
        if (!getState().conv) setState({ updateAvailable: true });
        break;
    }
  }

  dismissUpdate() {
    if (this.pendingVer) {
      try { localStorage.setItem("tilework.ver", this.pendingVer); } catch { /* private mode */ }
      this.pendingVer = null;
    }
    setState({ updateAvailable: false });
  }
```

Add the import at the top of `session.ts`: `import { onUpdateSeen } from "./ui/updateBanner";`

`web/src/ui/OfficeScreen.tsx` — in the overlays layer next to the announcement block (lines ~168-176):

```tsx
          {updateAvailable && (
            <div className="update-banner" role="status">
              <span>{t("update.available")}</span>
              <button className="btn" onClick={() => location.reload()}>{t("update.refresh")}</button>
              <button className="btn" aria-label={t("update.dismiss")} title={t("update.dismiss")} onClick={() => session.dismissUpdate()}><XIcon size={18} /></button>
            </div>
          )}
```

with `const updateAvailable = useStore((s) => s.updateAvailable);` alongside the other subscriptions (line ~41 area), the `session` import added if missing, and `t` already imported.

`web/src/styles.css` (mirrors `.toast`, line ~435):

```css
.update-banner { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); display: flex; gap: 8px; align-items: center; background: var(--panel); border: 1px solid var(--amber); padding: 8px 16px; border-radius: 10px; z-index: 10; }
```

`web/src/i18n.ts`:

```ts
  "update.available": "A new version is available — refresh when you're free.",
  "update.refresh": "Refresh",
  "update.dismiss": "Dismiss",
```

`web/src/net/protocol.ts` — in `Hello.cfg` (line ~72) add `ver?: string`:

```ts
  cfg: { speed: number; run?: number; tick: number; media: boolean; rec?: boolean; ver?: string; x: number; y: number; deny: number[]; lk?: number[] };
```

- [ ] **Step 5: Add the e2e checks and run everything**

Append to `e2e/scenarios/quick-wins.mjs` (before teardown):

```js
    // F4: a client that has seen an old version sees the banner after joining
    const c3 = await browser.createBrowserContext();
    const page3 = await c3.newPage();
    await page3.addInitScript(() => localStorage.setItem("tilework.ver", "oldversion"));
    await join(page3, "UpdateProbe");
    await waitFor(() => page3.evaluate(() => window.__tilework?.state?.updateAvailable === true), { timeout: 10000, what: "update banner" });
    await page3.evaluate(() => window.__tilework.session.dismissUpdate());
    check("dismiss clears and acknowledges the version", await page3.evaluate(() => window.__tilework?.state?.updateAvailable === false && localStorage.getItem("tilework.ver") === "e2e"), "");
    // a fresh browser (no stored version) never banners
    const c4 = await browser.createBrowserContext();
    const page4 = await c4.newPage();
    await join(page4, "FreshProbe");
    check("a first-seen version stores silently", await page4.evaluate(() => window.__tilework?.state?.updateAvailable === false && localStorage.getItem("tilework.ver") === "e2e"), "");
    await page3.close(); await page4.close(); await c3.close(); await c4.close();
```

Run: `node --test web/test` (PASS) → `cd web; pnpm exec tsc --noEmit` (clean) → `cd e2e; node run.mjs quick-wins` (PASS).

- [ ] **Step 6: Verify the Docker build picks up the stamp**

Run: `docker build -f deploy/Dockerfile --build-arg TILEWORK_VERSION=teststamp -t tilework:versiontest .` then run the container with a scratch DB and check the joined hello carries `cfg.ver == "teststamp"` (connect with any WebSocket client or reuse the compose smoke flow). If Docker Desktop is not available on this host, record "not run" in the status note — do not claim it.

- [ ] **Step 7: Commit**

```bash
git add server/internal/config/config.go server/internal/httpapi/server.go server/internal/world/world.go server/internal/world/wire.go deploy/Dockerfile e2e/run.mjs web/src/ui/updateBanner.ts web/src/store.ts web/src/session.ts web/src/ui/OfficeScreen.tsx web/src/styles.css web/src/i18n.ts web/src/net/protocol.ts web/test/updateBanner.test.ts docs/decisions/
git commit -m "version: build stamp in hello cfg.ver and a deferred update banner"
```

---

### Task 7: Docs, spec amendment, full verification

**Files:**
- Modify: `docs/superpowers/specs/2026-12-12-quick-wins-design.md` (F1 rule amendment)
- Modify: `README.md` (features table rows)
- Modify: `docs/status.md` (one row, executed results only)
- Modify: `docs/superpowers/specs/2026-12-11-feature-portfolio-brainstorm.md` (pack 1 status note)

**Interfaces:** none — documentation only.

- [ ] **Step 1: Amend the spec's F1 rule (found during implementation)**

The spec said "plain busy without a duration clears a pending expiry". The reconnect path re-asserts the same status without a duration, and clearing there would silently kill the timer on every reconnect. The implemented rule (and the tests in Task 1) is: **plain busy preserves a pending expiry; any different status clears it; busy with a valid duration re-arms it.** Update the F1 paragraphs in the spec to say exactly this.

- [ ] **Step 2: README features table** — add four rows to the table in `README.md` (§Features), in the established two-column style:

```markdown
| **Busy timer** | Set "Busy for 15/30/60 min" (or any 1–240) from the status menu; the server flips you back when it ends. |
| **Room live calls** | Room rows show who is inside and when that room's call is live. |
| **Reduced motion** | Follows your system's reduced-motion preference, with an override in Settings; the walk cycle stays. |
| **Update banner** | Self-hosted servers stamp their build; when a new version is deployed you get a dismissible banner — it never reloads by itself. |
```

- [ ] **Step 3: Run the whole verification and record it honestly**

Run, in order:

```bash
cd server; go vet ./...; go test -race ./...
cd web; pnpm exec tsc --noEmit; pnpm exec vite build
node scripts/lint-web.mjs
node --test web/test
cd site; node build.mjs; node check.mjs
cd e2e; node run.mjs
```

Expected: all gates green; the full suite includes `quick-wins` and every pre-existing scenario. On a loaded host a single flaky wait may trip one scenario — re-run that scenario standalone (`node run.mjs <name>`) and attribute the flake in the status note rather than re-running silently.

Then write ONE row into `docs/status.md` (§ the verified table) stating exactly what ran, where (OS, Chrome, real LiveKit), which checks passed, and anything NOT run (e.g. Docker stamp verification, `-race` if the toolchain is missing). Update the README "Status" table row if it references this work. Add a status line to the portfolio brainstorm doc: pack 1 implemented, pointer to the status row.

- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/specs/2026-12-12-quick-wins-design.md docs/superpowers/specs/2026-12-11-feature-portfolio-brainstorm.md README.md docs/status.md
git commit -m "docs: quick-wins pack — spec amendment, README rows, executed status"
```

- [ ] **Step 5: Critics round**

Per the gauntlet: run the three independent critics (invariants, regression, UX) over the diff, fix every blocker/major red-first, and record the round. The UX critic must look at frames: the busy chip, the room row marker, the settings select and the banner at 1280×720, 800×450 and 390×844.

---

## Self-Review (done while writing)

- **Spec coverage:** F1 → Tasks 1-2; F2 → Tasks 3-4; F3 → Task 5; F4 → Task 6; evidence/docs → Task 7; the spec's "hello se", "cfg.ver", "ac cc", "st m" all appear; ADR → Task 6. Spec amendment (F1 preserve-vs-clear) surfaced during design and recorded in Task 7.
- **Placeholders:** every code step has complete code; the two "read the neighbouring markup" notes are bounded (they pin the exact assertion/behaviour, not the content).
- **Type consistency:** `statusUntil` (store) / `statusUntil` (Player) / `se` (wire); `areaCallCounts` / `cc`; `updateAvailable` / `onUpdateSeen` / `pendingVer`; `SetStatus(ctx, s, mins)` used consistently in Tasks 1-2; `sendHello(p, now)` updated at both call sites (world.go:647, world_test.go:534).
