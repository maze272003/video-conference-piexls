# Phase 8 Specification (Proposed) — Virtual Office Experience

Audit-first result: the office experience is already deep (avatars, editor, whiteboard, knock/lock, follow, spotlight, pets, emotes). Phase 8 is a **consolidation phase**: two essential capabilities that close real gaps, plus optional polish. No new authorization surfaces, no migrations, no LiveKit changes.

## 1. Executive summary
Essential: (A) an organization-wide presence panel ("who is online, where") built from the existing world registry; (B) a room directory (rooms + live occupancy + my permission per room) reusing Phase 6 APIs. Optional (only if time allows): contextual `use` interactions beyond portals; idle avatar animation; mobile panel polish.

## 2–4. Current architecture / findings / preserve
See `docs/phase-8-audit.md`. Preserve verbatim: server authority, the authz engine, ws per-connection admission, batched AOI updates, PixiJS-owns-animation invariant, i18n dictionary, e2e suite.

## 5–6. Essential A — organization presence
- Server: `httpapi` aggregates online members per organization from the live world registry (already in memory) behind `GET /api/orgs/{org}/presence` — members only, org-scoped, returns {userId, name, status, workspace name} for *online* members only; rate-limited via orgLim; no positions (no new tracking surface).
- Client: an "Online now" section on the org dashboard + a count badge in the org switcher; poll every 30 s + on focus (the notification-bell precedent); clicking navigates to the workspace (if authorized).
- Security: only org members see it; only workspaces the viewer may enter reveal their name (Phase 6 room/workspace checks reused for the click-through).

## 7. Essential B — room directory
- Server: `GET /api/orgs/{org}/workspaces/{ws}/rooms` extended (or a sibling endpoint) with live occupancy counts from the world snapshot + the caller's RoomPerms per room (engine already exists; occupancy per area already maintained by Phase 7).
- Client: a "Rooms" panel on the workspace page listing name, access mode, occupancy/capacity, and my permission (Enter/Moderate badges); empty/loading/error states; a11y labels; clicking focuses the minimap/entrance.

## 8. Presence & collaboration interactions
No changes to in-office interactions (already extensive). The directory and presence panel are read-only views over existing authoritative state.

## 9. UI/UX improvements
Directory + presence panels follow the `dept-section` pattern, i18n keys, keyboard-reachable, `Modal` where dialogs are needed. First-time tour deferred (optional).

## 10. Performance requirements
- No new per-tick work: presence aggregation happens per-request (registry read, O(worlds)); the directory occupancy comes from the already-maintained `areaOcc`.
- Poll cadence 30 s + focus (matches notifications); payloads capped (≤200 rows, keyset if needed).
- No additional React re-renders in the world view (panels live outside the canvas loop).

## 11. Security requirements
Org-scoped reads only; foreign orgs 404; presence reveals online-ness to members only; directory reuses `wsRef` + `authz.RoomAccess` verbatim (no parallel permission logic — hard rule).

## 12. API/WebSocket implications
Two new GET endpoints (org presence, workspace room directory). No new ws events, no protocol changes (`web/src/net/protocol.ts` untouched).

## 13. Database impact
**None.** Both features read live state (world registry + occupancy table).

## 14. Testing strategy
- Go: org-scope isolation (foreign org 404), presence correctness across two worlds, directory occupancy vs `areaOcc`, permission column vs engine matrix, rate limits.
- Browser: extend `room-permissions` or add `presence-directory.mjs` — owner sees rooms+occupancy; second user joins a room → count updates; member vs guest visibility; foreign org denial. Five-run stability + full sweep.
- Security review: Gemini rounds 1–2 as in prior phases.

## 15. Accessibility
Real headings/labels, aria-labels on counts, keyboard navigation to panels, zero axe violations (a11y scenario extended to cover the new panels).

## 16–17. Stages & dependencies
1. Org presence endpoint + Go tests → 2. Presence UI → 3. Room directory endpoint + tests → 4. Directory UI → 5. e2e + sweep → 6. Gemini rounds → 7. report. No cross-stage file conflicts (server files vs UI files split).

## 18. Risks
Presence enumeration could feel surveillance-y → ship online-only + workspace-level location (never coordinates); registry reads under many worlds → O(worlds) with per-world member maps already in memory; directory could leak private room names → engine-gated visibility (View required) enforced server-side.

## 19. Rollback
Pure additive endpoints + UI sections; revert the commit. No data, no migrations.

## 20. Acceptance criteria
Essential: both panels live, org/tenant isolated, permission-correct, zero new axe violations, full regression green (8 Go packages, 7+2 browser suites, 5× stability on new scenario), Gemini ship verdict, no perf regression in perf scenario. Optional items are explicitly non-blocking.

## Essential vs optional
ESSENTIAL: A (org presence), B (room directory). OPTIONAL (each needs its own mini-spec before work): contextual `use` interactions, idle animations, mobile panel polish, guided tour.
