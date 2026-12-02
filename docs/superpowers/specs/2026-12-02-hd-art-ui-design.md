# HD pixel art and UI polish — design

Date: 2026-12-02 · Status: approved by the user (direction), spec review pending

## Goal

The user asked: "improve the map and the character not pixelated increase the UI".
Meaning agreed with the user:

1. The world (map, characters, pets) should stop reading as blocky low-resolution
   pixel art: repaint everything at **2x pixel density** ("HD pixel art"), keeping the
   code-drawn retro identity but with modern-pixel-game fidelity.
2. The DOM UI should be **bigger and cleaner** while keeping the GBA dialog-window
   identity (cream panels, orange tabs, pill buttons).

## Non-goals

- No protocol, server, collision or world-coordinate changes: a tile stays 16 world
  px, the server stays authoritative, movement speed and feel are unchanged.
- No smooth/vector/antialiased rendering: all art stays code-drawn pixel art
  (AGENTS "original assets only"; nothing traced from any game).
- No third-party assets or fonts; no new dependencies.
- No camera zoom slider or user-facing zoom settings.

## Art layer: `ART = 2` art px per world px

New shared constant `ART` (value 2) exported from `web/src/game/art/pixel.ts`;
all painters move to a 32 art-px tile grid.

- `web/src/game/art/tiles.ts` — repainted at 32 art px per tile: 4 planks per tile
  with grain lines, beveled plates with fine joints and specular dots, denser carpet
  dither with patterned borders, banded walls with more shading steps (cream wall
  texture, trim stripe with highlight/shadow, wood-grain wainscot, baseboard), and
  every prop redrawn with 2x detail: desks (monitor glare, stand, keyboard keys),
  chairs, plants (leaf-level detail), couch, tables, reception desk, bookshelves
  (spines), coffee machine, whiteboards, lamps (glow falloff), rugs, notes, images,
  embeds, portals, spotlights, windows (glass reflection, sky gradient) and posters.
- `web/src/game/art/characters.ts` — cell 18x26 → **36x52** (content 32x48, FEET_Y
  48): eyes with pupils and highlights, hair with strands and flow (all 12 styles x
  front/side/back), facial hair (5), accessories (4), clothing folds, jointed walk
  frames, mirrored right-facing, per-cell outline (2 art px = same visual weight as
  today's 1).
- `web/src/game/art/pets.ts` — cells 16x16 → **32x32** (all 33 kinds), same detail
  upgrade.
- Bakes: map canvas `map.w*32 x map.h*32`; avatar sheet `36*3 x 52*4`; pet sheets
  2x. Sprites get `scale = 1/ART` in the world container so world positions,
  collision boxes and depth sorting are bit-for-bit unchanged. Anchors keep their
  ratios (FEET_Y/CELL_H).

## Camera: every art pixel maps to whole backing-store pixels

Today: `S = floor(min(W/320, H/200))` clamped to [2,6], positions rounded to whole
CSS px — on fractional-DPR displays (Windows 125/150%) an art pixel lands on a
non-integer number of device pixels, so pixel widths wobble while walking.

New rule (computed in the layout pass):

- Let `r` = renderer resolution (existing cap: `min(DPR, eco ? 1 : 2)`), `Wdev = W*r`,
  `Hdev = H*r` (backing-store px).
- `k` = backing-store px per **art** px, integer:
  `k = clamp(floor(min(Wdev/640, Hdev/400)), ceil(max(Wdev, Hdev)/1024), 6)`.
  - Upper bound keeps the view at least the 320x200 world-px reference.
  - Lower bound guarantees the view half-extents never exceed the server's 256 px
    AOI radius (Chebyshev): view width = `Wdev/(2k)` world px, so `k >= Wdev/1024`
    gives half-width ≤ 256. This also fixes today's ultrawide overreach.
  - If the bounds cross (very wide screens), AOI safety wins.
- `S = 2k / r` (world scale in CSS px). Examples: 1080p at DPR 1 → k=2, S=4; DPR
  1.25 → k=3, S=4.8 (art px = exactly 3 device px); 4K DPR 2 → k=4, S=4.
- Camera and entity screen positions snap to the art-pixel grid (multiples of
  `k/r` CSS px), so scrolling and walking show no pixel-width wobble.
- `screenToTile` keeps working unchanged (it divides by S).
- On DPR > 2 displays the backing store is upscaled uniformly by the browser (the
  whole app, DOM text included, gets the same treatment) — art pixels stay exact in
  the backing store; that is the best available.

## Integration points

- `WorldView.ts`: new zoom formula in `layout()`; `mapSprite.scale = 1/ART`; avatar
  and pet sprite scale `1/ART`; the few places multiplying cell sizes by `S`
  (name-tag offset, emote bubble offset) switch to world-space sizes
  (`CELL_H/ART`); camera/entity snapping as above; `setEco` unchanged behaviour.
- `avatars.ts` / `mapArt.ts` / `pets.ts`: bake at 2x, keep `nearest` sampling and
  the texture cache/destroy discipline.
- `AvatarEditor.tsx`: consumes the new cell sizes; the preview renders at 2x
  detail (visual size tuned in the plan so the panel layout still fits phones).
- `web/dev/art-preview.*`: default sprite zoom halved (same visual size, 2x
  detail); `window.artExport` exposes the new sizes.
- e2e art scripts (`export-art.mjs`, `art.mjs`, `screens.mjs`): updated for new
  sheet/canvas sizes; site assets (`site/assets/map.png`, sheets, `walk.gif`,
  `banner.png`, `game-*.png`) regenerated.
- Minimap reuses the baked map image (sharper for free, no re-render).

## UI polish: bigger, calmer, same game identity

All in `web/src/theme-gba.css` plus targeted layout rules in `web/src/styles.css`
(layout stays in styles.css, skin stays in theme-gba.css — the existing split):

- Typography: body base 16px; chat/panel body text 15-16px; headers and h2 tabs
  larger; consistent line-height.
- Touch targets: `.tabs button` 46 → 52px; buttons and inputs ≥ 44px effective
  height; roomier panel and modal padding (~25% more).
- Consistency: one spacing/size token set; unified hover/active/focus states
  (coral focus ring kept); text contrast ≥ 4.5:1 on every new background.
- New user-visible strings (aim for none) go through `web/src/i18n.ts`; dialogs
  keep `Modal`; the `a11y` e2e scenario must stay at zero axe violations.

## Acceptance criteria (observable behaviour)

| # | Criterion | Seam |
| --- | --- | --- |
| 1 | The app picks a zoom with `S*r/ART` an exact integer (±0.01) for the test window's size and DPR, exposed via `window.__tilework` | e2e scenario (new checks in an existing ui/zoom scenario) |
| 2 | Visible world half-extents ≤ 256 world px (AOI) at the chosen zoom | same e2e scenario |
| 3 | Baked map canvas is exactly `map.w*32 x map.h*32` | `e2e/export-art.mjs` / art-preview `window.artExport` |
| 4 | Avatar sheet canvas is exactly 108x208 (36x52 cells) | `e2e/export-art.mjs` |
| 5 | During a scripted walk, camera samples are art-grid aligned (position modulo `S/ART` within 0.01 CSS px) | e2e scenario via `window.__tilework` |
| 6 | Interactive controls ≥ 40px, primary controls and inputs ≥ 44px computed height; chat body text ≥ 15px | e2e DOM getComputedStyle checks |
| 7 | Whole gauntlet suite green (`scripts/gauntlet.sh` no arguments); a11y scenario zero axe violations; web lint, tsc, go vet/race pass | gauntlet gates |
| 8 | `docs/art-style.md`, `docs/status.md`, README status table updated; new ADR in `docs/decisions/`; regenerated site assets are 2x resolution | docs review + file checks |

Criteria 1-6 must be written as red checks on the baseline commit first (gauntlet
round 0 brief: `.gauntlet/hd-art-ui.md`).

## Risks and mitigations

- **Size of the repaint** (tiles ~440 lines, characters ~480, pets ~350): staged
  gauntlet rounds (camera → characters+pets → map → UI), each with its own gates
  and critic pass; art iterated via the art-preview page and export scripts.
- **Mixed density between rounds** is accepted only inside the working branch,
  never on a green gate record; the final round ships one consistent density.
- **Fractional CSS zoom** (S = 4.8 at DPR 1.25): art pixels stay exact in the
  backing store by construction; label/DOM rendering is unaffected (HUD is in
  screen space).
- **Texture memory**: baked map texture grows 4x (e.g. 60x40 map → 1920x1280
  canvas); still one texture, one draw call — well within budget; measured in the
  stats HUD (frame ms) and the existing render-on-demand counters.

## Sequencing (gauntlet rounds)

1. Round 1 — camera/zoom crispness + red checks for criteria 1, 2, 5.
2. Round 2 — characters + pets at 2x (criterion 4) + editor/preview wiring.
3. Round 3 — map at 2x (criterion 3) + minimap + export scripts + site assets.
4. Round 4 — UI polish (criterion 6) + docs/ADR/status (criterion 8) + full-suite
   green record (criterion 7).
