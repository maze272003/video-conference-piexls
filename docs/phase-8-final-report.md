# Phase 8 Final Report — Virtual Office Experience (Presence + Room Directory)

Baseline: main @ 23ba39b (Phases 1–7 shipped). Working tree uncommitted — commit/push NOT yet authorized this phase.

## 1. Executive summary
The audit confirmed the office experience is already deep (avatars, editor, portals, whiteboard, knock/lock, follow, spotlight, pets, emotes, capacity). Phase 8 stayed a consolidation phase: two essential read-only capabilities — **organization presence** ("who is online, where, at workspace granularity") and a **room directory** (rooms + live occupancy + my permissions) — with zero migrations, zero ws-protocol changes, and the Phase-6 authz engine reused verbatim. Three Gemini rounds (adversarial → do-not-ship → focused): final verdict **ship**.

## 2–3. Audit findings → implementation
See `docs/phase-8-audit.md` / `docs/phase-8-spec.md`. Implemented essentials only:
- **World** (`world.go`): `evPresence`/`evOccupancy` events; `World.Presence` (id/name/status, world-goroutine truth, no coordinates) and `World.AreaOccupancy` (**keyed by area ID** — compiled maps filter archived areas, index keys would shift).
- **Presence API** (`httpapi/presence.go`): `GET /api/orgs/{org}/presence` — orgRef member scoping (foreign 404), guest denial, the workspace→name index built from `WorkspacesForCaller` **using the target org's role** (orgRef's third return — not the session's active-org role), rows sorted by workspace/name, orgLim rate limit.
- **Directory** (`httpapi/workspace.go` listRooms): additive `myPerms` (camelCase-tagged `authz.RoomPerms`) and `occupancy` — occupancy revealed **only for rooms the caller may view**.
- **UI**: "Online now" dashboard section (30 s + focus polling, count badge, empty state, i18n) and room rows with occupancy pill, accessible locked pill, moderator badge.

## 4. Test evidence (all executed)
- Go: vet clean, **8/8 packages** incl. `presence_test.go` (tenant scoping, 404 foreign, 401 anonymous, directory perms). `-race`: NOT EXECUTED (no cgo).
- Frontend: tsc / lint-web / vite build clean.
- Browser: `presence-directory` **8/8 × 5 consecutive runs** (empty → online at workspace granularity → member view → foreign 404 → **live occupancy rises when standing in a room** → hard-disconnect clears after the 10 s grace → section renders); full regression green: auth 10/10, onboarding 12/12, admin 16/16, a11y 17/17, invitations 5/5, join-requests 14/14, room-permissions 12/12. LiveKit suites NOT EXECUTED (no SFU binary).

## 5. Gemini (three rounds, no fabrication)
- **R1** (fix first: 3 majors): occupancy leak for non-View rooms; area-index mismatch with archived areas; team-workspace disclosure via the unscoped index. Plus minors: untested occupancy, map-order shuffle, PascalCase JSON; info: locked-pill label.
- **R2** (do not ship): caught two regressions in my fixes — `se.OrgRole` (session's org) used instead of the target-org role, and the room-members dialog still reading PascalCase keys.
- **R3** (focused): both resolved, repo-wide sweep found zero leftovers, reviewer re-ran vet/tests/tsc/scenarios — **VERDICT: ship**.

## 6. Security & privacy
Presence = online-ness + workspace NAME for org members, never coordinates; guests denied; workspaces revealed strictly per `WorkspacesForCaller` (org-wide + own teams); room occupancy hidden for rooms the viewer cannot view; foreign orgs 404; no new trust in client input; no per-tick work (per-request O(worlds × players) aggregation).

## 7. Known limitations / deferred (optional, each needs a mini-spec)
Switcher badge + presence click-through navigation; contextual `use` interactions beyond portals; idle animations; mobile panel polish; guided tour.

## 8. Rollback
Additive endpoints + UI sections; revert the commit. No data, no migrations, no protocol changes.

## 9. Release recommendation: **SHIP**
