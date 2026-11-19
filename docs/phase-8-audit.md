# Phase 8 Audit — Virtual Office Experience

Audit-only (no implementation). Baseline: main @ 23ba39b (Phases 1–7 shipped).

## 1. Avatar system — fully implemented
- Rendering: `web/src/game/art/characters.ts` (pure-canvas painters, original pixel art) + `avatars.ts`; drawn by the PixiJS world (`WorldView.ts`, 1 084 lines) with AOI culling.
- Customization: `AvatarEditor.tsx` (skin/hair/shirt/palette params, persisted in prefs/avatar), join-time editor, profile editor in settings.
- Movement/animation: server-authoritative positions with client prediction; direction sprites; walking animation states in WorldView; guided walks (`GoTo`, follow/lead) server-steered (`world.go:241,828`).
- Identity: name labels, speaking indicators, screen-share badges, pets (`pets.ts`, `petFollow.ts`), status (busy/away) via `StatusMenu`.
- Performance: sprite-based, batched; `perf.mjs` scenario pins fps/latency; eco mode caps videos.
- Limitations: no idle "breathing" animation; emotes are overlays (`emotes.ts`), not avatar-state; no per-user title/bio rendering.

## 2. World and map — fully implemented
- Map format/validation/collision in `internal/gamemap` (areas: reception|desks|social|room|zone; access modes; capacity since Phase 7); default office map; map editor UI (`MapEditor.tsx`, `ObjectDialog.tsx`; `editor` e2e scenario green); persistence via `offices.map_json` + `map_rev` hot reload (Phases 3–7 verified repeatedly).
- Collision + boundaries server-side (`canStand`), spawns admission-aware (Phase 7 fix), portals/teleport (`features.go`) with admission checks.
- Limitations: map editor is admin-only per office; no per-area "you are entering X" toast beyond the conv line; zone visuals are static.

## 3. Real-time presence — implemented, incomplete
- In-office presence: world broadcasts batched updates at 10–15 Hz with AOI; nearby discovery implicit; reconnect handled (`resilience`, `presence` e2e); population stats per world.
- **Gap (verified)**: no cross-office/cross-workspace "who is online in the organization" view — presence ends at the office boundary; org members can't see which workspace colleagues are in. The world registry (`httpapi` worlds map) holds the data implicitly.

## 4. Interactive environment — already extensive (verified in `ws.go` + UI)
Working today: scoped chat, emotes (`emo`), raise hand (`hand`), notes (`note`, 400-rune cap), wave (`wave`), interactive objects/`use` + portals, follow/lead guided walks, door lock/knock/knock-answer for private offices, shared whiteboard (`wb`, `WhiteboardDialog.tsx`), spotlight rooms, office-wide admin announcements (`Announce`), status states, minimap, touchpad + keyboard shortcuts (`ShortcutsDialog`).
- Limitations: `use` interactions are portal-centric (features.go); desks/social areas are visual zones without object-level interactions; no "room directory" (list of rooms + live occupancy + my permission) — room discovery relies on walking + minimap.

## 5. UX — solid, with gaps
Working: onboarding (Phases 2–5), dashboard navigation, dialogs (`Modal` focus trap), loading/empty/error states in panels, i18n, a11y scenario at zero violations.
- Gaps: no global room/workspace occupancy overview; first-time office tour missing (shortcut help exists); mobile is serviceable (touchpad) but panels are desktop-first.

## 6. Performance — measured and guarded
AOI + spatial grid + batched 10–15 Hz updates + bounded queues + eco mode; `perf.mjs` and loadgen results recorded in bench; animation kept out of React (invariant respected). Watch items: presence payloads grow with population; video tiles dominate CPU (eco caps help).

## 7. Architecture & security — strong
Server-authoritative world; ws admission re-checked per connection (Phase 3); Phase 6 room grants enforced at movement + formation; Phase 7 capacity + fake-SFU fail-closed; one authz engine. All interaction events are server-validated (text caps, rate limits, admission). Phase 8 must not add client-trusted state.

## 8. Classification summary
| Feature | Status |
| --- | --- |
| Avatars (render/custom/anim/identity) | Fully implemented |
| Map/world/editor/portals | Fully implemented |
| In-office presence + reconnect | Fully implemented |
| Cross-org/cross-workspace presence | **Missing** |
| Interactive objects (`use`) | Implemented, portal-centric only |
| Room directory/occupancy overview | **Missing** |
| Whiteboard/notes/emotes/hand/wave/follow/knock/announce | Fully implemented |
| Mobile layouts | Needs optimization (optional) |
| Idle animation/avatar titles | Missing (optional polish) |
