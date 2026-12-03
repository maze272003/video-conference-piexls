# 0025: One dark token system for the application shell

Date: 2026-12-03. Status: accepted.
Supersedes the *visual* half of [0023](0023-two-window-styles-and-dock-layout-contracts.md):
the light-paper `.modal.system` window becomes a dark shell window. Every layout contract
from [0021](0021-office-header-and-meeting-workspace.md) and 0023 — the dock caps,
`--dock-h`, the sheet bands, the z-index ladder — is explicitly untouched and re-verified.

## Context

The Discord-inspired UI audit (`docs/ui-ux/discord-inspired-ui-audit.md`, 2026-12-02)
walked every user-visible surface of the client and found the shell without a design
system: `styles.css` declared a dark violet token set, then `theme-gba.css` overrode the
tokens and re-skinned everything with the light handheld palette, so two full palettes
were live at once and each component baked whichever it was last touched against. The
shell's iconography was emoji and Unicode glyphs in the DOM (the audit's §3.1 inventory:
`☰` `⚙` `🔔` `🗺` `🔊` `✕` `▾` …), presence had three competing mechanisms
(`statusColor` inline styles, `.dot.online` classes, rec-dots), and 0023's
`variant="system"` dialog style shipped light paper inside an otherwise dark chrome.

The round brief pinned the boundary before any code: the **application shell** (auth,
onboarding, org dashboard, teams, office chrome, dialogs for account/system surfaces)
gets the dark treatment; **the pixel office itself** (PixiJS world, in-world GBA windows,
the map editor canvas, meeting media) keeps the handheld-RPG skin. Discord is the visual
inspiration only — the palette stays Tilework's violet/amber, no proprietary asset is
copied, and every accessible name stays byte-identical so the e2e suite is the gate.

## Decision

- **One dark token layer in `:root`** (`styles.css`): surfaces `--surface-0..3`
  (`#14121f`, `#1b1830`, `#241f42`, `#2d2752`), text `--text-1..3` (`#f2eefc`,
  `#a49fc4`, `#6e6a92`), `--interactive #3a3560`, `--accent #ffb84d` /
  `--accent-ink #2a1d05`, radii `--r-sm/md/lg/full` (6/10/14/999 px), a `--fs-*`
  type scale (12–26 px), control floors 32/36/44 px, `--focus-ring`, and a
  `--st-*` hover/active/disabled state contract shared by `.btn`/`.chip`. The legacy
  aliases (`--bg`, `--panel`, `--ink`, `--muted`, `--amber`…) re-point at the new
  tokens, so untouched rules keep resolving.
- **The GBA skin is rescoped, not deleted.** `theme-gba.css` now paints only the game
  surfaces — `.modal.game`, `.editor`, `.toast`, `.convline` — re-declaring the
  handheld palette inside those scopes; it no longer overrides the shell's tokens. The
  game windows keep the cream/orange look; the audit's "two systems fighting" is
  resolved by scope, not by a third palette.
- **`.modal.system` is the dark shell window**: `--surface-3` floating card,
  `--interactive` border, `--r-lg`, deep shadow, the base modal column — plus a
  title-row grid for the dialogs that carry a close button
  (`.modal.system:has(> .modal-x)`: the X rides the h2 row's right column, body and
  footer span the full width; `:has()` keeps the X-less system dialogs — admin,
  invite, recordings, media — on the plain column). The UX critic caught the first
  cut dropping the X below the title because only the base column applied. Dialogs
  pick the variant by surface: settings, admin, invite, shortcuts, media consent and
  the recordings dialog are system; the object and whiteboard dialogs (in-world
  artifacts) are game. One deviation from the planned map: **MediaDialog ships
  `system`, not `game`** — the game cream with the scoped muted ink measured 3.83:1
  on the consent dialog (axe, three nodes), under WCAG AA; the zero-axe-violations
  rule wins. The full-suite a11y pass caught the same muted-on-cream pair once more
  inside a kept game window — the whiteboard's field label, also 3.83:1 — fixed in
  the skin rather than by switching variants: light-surface field labels and `.muted`
  captions now take the handheld ink (`#484850`, 8.4:1 on the cream;
  `theme-gba.css` pairs the rule with the field-input rule; the invariants critic
  found the same 3.83:1 on the object dialog's and map editor's `.muted` notes, so
  the ink covers both).
- **One icon set** (`Icons.tsx`, 32 stroke icons, `aria-hidden` by construction, pinned
  sizes). Every DOM emoji/Unicode glyph in the audit's §3.1 inventory is converted;
  accessible names (`aria-label`/`title`/`aria-pressed`) are byte-identical, which is
  e2e law. **Provenance: the path data is Lucide's, copied verbatim**
  ([lucide-icons/lucide](https://github.com/lucide-icons/lucide), **ISC Licence**) —
  the file header carries the note; no Lucide package or build step enters the repo,
  the geometry is 32 static strings. (The first draft's header claimed "hand-written
  Lucide-style" — false; the invariants critic caught it and the claim is corrected.)
  Two deliberate survivors: the sidebar section chevrons `▾`/`▸` and the EMOTES
  payload emoji (Pixi-drawn game content). The chevron survivor hides a trap the
  regression critic untangled: `sidebar.mjs`'s
  `textContent.trim().startsWith("Members")` matcher is **dead code today precisely
  because** the button's text starts with the glyph — the `?.click()` never fires and
  the members section is expanded by default. Converting the chevron to an
  `aria-hidden` svg would *revive* the matcher, click the expanded section closed,
  and time out the `.sb-search` wait; the trap comment sits on the matcher
  (`e2e/scenarios/sidebar.mjs`) so the next icon round reads it before converting.
- **One presence mechanism**: `StatusDot` with class-based dots and a
  `--sdot-ring` custom property per surface. The `statusColor` inline-style map is
  deleted; the `.dot`/`.rec` ad-hoc dots are gone. The dots are static — no pulse or
  breathe animation (the brief pinned no pulse; an away-breathe keyframe survived the
  first cut and the UX critic's m2 removed it).
- **Discord-style chat rows, render-only**: a 44 px `<time>` gutter (a `time` element,
  deliberately not a span, to protect the `.msgs .msg span` e2e selector), 7-minute
  sender grouping with the name header on group start, and a hover-actions pill
  (DM scope, jump-to-person) composed from existing i18n keys — zero new keys, zero
  protocol or store changes. The gutter timestamp is `--text-2` with
  `white-space: nowrap` and a pinned 24-hour `en-GB` format plus a machine-readable
  `datetime` attribute: the first cut's `--text-3` measured 3.39:1 on `--surface-1`
  (2.72:1 on hover) at 12 px — under AA; `--text-2` measures 6.8:1 / 5.5:1, the
  pinned format keeps a 12-hour string from ever overflowing the gutter, and the
  locale pin keeps screenshots deterministic (UX critic M2 + m2/m4). The unread
  divider from the plan was honestly skipped: the `unread` counter is scope-agnostic
  and resets on tab open, so a per-scope divider is not trivially derivable.
- **A known axe blind spot is documented and worked around**: the world view canvas
  is absolutely positioned and geometrically overlaps every HUD element, so axe's
  `color-contrast` check returns "incomplete" (overlapped) for the whole office —
  the office audits gate structure (names, roles, labels, focus order), never color.
  The chat timestamp is therefore gated by a direct computed-style check in
  `a11y.mjs` that walks to the nearest opaque ancestor, computes the WCAG relative
  luminance ratio, and asserts ≥ 4.5:1 — it ran red at 3.39 before the token fix.
- **Meeting chrome skinned dark, geometry frozen**: the warm browns became
  `--surface-0/1/2` + `--interactive` + the radius ramp; the participant rail, control
  pill, dock strip and share tools are tokenized. `--dock-h`, the dock caps and the
  phone-sheet bands from 0023 are untouched and re-verified by `rooms` +
  `meeting-layer`.
- **The game-grid contract is now load-bearing and documented in code**: a
  `variant="game"` dialog must provide `.modal-body` (row 2, the scrollable middle)
  and `.modal-foot` (row 3) children — the grid template is two columns by three rows,
  and bare children auto-place into it. The round's two phone-width regressions came
  exactly from violating this (measured: the note dialog's Close flung to x = −30 by
  `justify-content: flex-end` in a collapsed `1fr` column; the whiteboard swatches
  shrunk to 6 px because the canvas's intrinsic 800 px inflated the `auto` column and
  the palette's wrapping flex row shrank inside the collapsed column). Both dialogs
  now follow the Settings/Shortcuts structure.
- **The e2e bell matcher moved off glyph text** (integrator): `responsive.mjs` clicks
  `.nt-bell button` instead of matching the `🔔` textContent, and the hidden emoji
  marker the shell carried for the old matcher is deleted. No glyph-text matcher
  remains in `e2e/`.

## Consequences

- Performance: no change to any hot path. All styling is static CSS; the token layer
  adds custom properties, not rules; icons are inline SVG with `aria-hidden`; chat
  grouping is a per-message timestamp comparison. React never animates (invariant 7);
  no new DOM scale (the chat gutter adds one `time` element per row).
- Maintenance: one token layer to keep WCAG-checked (the audit's contrast notes now
  have a single place to land); the game skin lives in one scoped file; new dialogs
  pick a variant by surface, and the game variant documents its grid contract in the
  code that uses it. The surviving glyph exceptions (sidebar chevrons, EMOTES) are
  documented here so the next round can retire them deliberately.
- Install: no new dependencies.
- Known pre-existing finding, documented not fixed: the committed CSP
  `connect-src 'self' ws: wss: …` (`server/internal/httpapi/server.go`) blocks
  livekit-client's plain-HTTP `/rtc/v1/validate` fallback fetch when a signal WS
  upgrade aborts mid-attempt on a self-hosted HTTP SFU — invisible in production
  (HTTPS origins are allowed), console-noise in dev/e2e under load. Production CSP
  stays strict; a future round may add a dev-only `http:` allowance or a benign
  e2e filter line with the exact logged text.
- Verification: the full 33-scenario browser suite green in one quiet-host run on the
  built client (`.gauntlet/green-discord-full6.log`, CI 800x450 viewport, real
  LiveKit) with runs 1–5 kept as honest history: two killed by a concurrent session's
  overlapping runs, run 3 completed with three single-check failures fixed
  red→green, run 4 completed 31/33 with two single-check load flakes re-run
  standalone green (`.gauntlet/green-discord-pair-rerun.log`, 45/45 and 24/24), run 5
  died at scenario 8 to a 20 s acceptance wait under the host's background load and
  re-ran standalone green 10/10 (`.gauntlet/green-discord-invnav-rerun.log`); the
  round's red→green fixes re-ran green (`.gauntlet/green-rm-fix.log` responsive
  23/23 + responsive-mobile 67/67; `.gauntlet/green-idle-roster-fix.log` idle 7/7;
  `.gauntlet/green-discord-fix-trio.log` a11y 17/17 + movement 24/24); fake-SFU
  `recording` 19/19 (`.gauntlet/green-discord-recording.log`, re-run after the critic
  fixes in `.gauntlet/green-discord-recording2.log`); static gates clean (gofmt,
  go vet, `go test -race`, tsc `--noEmit`, tsc-tests, `vite build`, `lint-web`, web
  unit, site build+check), re-run after the critic fixes
  (`.gauntlet/green-discord-static-gates2.log`) and on the final tree including this
  ADR (`.gauntlet/green-discord-static-gates3.log`, tree `d92c9edd1917`); before/after shell screenshots 24/24
  (`.gauntlet/discord-shots-{before,after}/`, same selectors, same stack); three
  independent critics (invariants, regression, UX) reviewed the round read-only —
  0 blockers, 3 majors, all closed red→green: the system dialogs' close button fell
  below the title (now a gated title-row grid), the chat timestamp measured 3.39:1
  at 12 px (now `--text-2` and gated by a direct computed-style WCAG check, red: 3.39
  in `.gauntlet/red-a11y-fix-gates.log` — the same probe also exposed that axe's
  color-contrast returns "incomplete" for every office HUD element, the world canvas
  geometrically overlaps them all), and the icon header's "hand-written" claim was
  false (path data is Lucide's, verbatim — ISC Licence, noted here and in the file);
  the actionable minors too (`.muted` ink on cream 3.83:1 → 8.4:1, away-breathe
  removed per the no-pulse pin, timestamp `nowrap` + pinned 24h `en-GB` +
  `datetime`), the remaining minors are documented deviations in the round record
  §6.1; after the fixes the full suite re-ran 33/33 with zero failed checks
  (`.gauntlet/green-discord-full8.log`, one flaked attempt kept as history in
  `.gauntlet/green-discord-full7.log`), `a11y` 19/19; the round landed inside a
  concurrent session's mixed commit `309dc89` (their broad `git add` swept the
  uncommitted tree) with this session's fix tail and docs landing separately — see
  the round record's landing note.
