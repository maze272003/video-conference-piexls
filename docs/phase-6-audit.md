# Phase 6 Audit — Room Permissions & Access Control

Baseline: main @ 5c41aa4 (Phases 1–5 shipped). Working tree clean. No convex/Graphify present; governing guidelines = AGENTS.md.

## 1. How rooms actually work (verified in code)
- **A room IS a map area**: each workspace office stores its map as `offices.map_json`; areas carry `Access{Mode, Users}` with five modes (`gamemap/map.go:19-25`): `open`, `members`, `admins`, `list`, `office` (private office: open until assigned, then owner-only).
- **Enforcement point**: `world.AllowedIn(area, uid, role)` (`world/world.go:851-871`) — a single function consulted by the server-authoritative movement/admission path. `role` is the *workspace-level* binary `admin|member` derived from `EffectiveWorkspaceRole`; `list` = admins + explicit user IDs; `office` = admins + assigned owner IDs.
- **Room CRUD** (`httpapi/workspace.go` + `store/workspace.go`): create/patch/delete gated by `roomManage` (org owner/admin or team owner/admin of the workspace's team); per-workspace slug uniqueness (≤32 chars); edits bump `map_rev` and hot-reload live worlds (`reloadWorkspaceMap`).
- **Workspace admission** gates everything transitively: `CanJoinWorkspace` on every ws connect (Phase 3), org-wide vs team-scoped.

## 2. What's missing (the gap this phase closes)
1. **No room-level roles**: no room owner/moderator/member model — only the binary workspace role + an opaque user list inside map JSON.
2. **No room membership API**: access lists are editable only through the raw map editor (`map.update` audit action); no member add/remove endpoints, no per-room audit trail.
3. **No moderation capabilities**: knock/lock exists in the world for offices, but nobody but workspace admins can respond or manage participants.
4. **List changes are invisible to running worlds** unless the map is re-saved (access lists live inside `map_json`).
5. **No permission overview**: the UI cannot show who may enter a room or why.

## 3. Integration points that already exist and must be reused
- `authz.EffectiveWorkspaceRole` / `CanManageTeam` — the role hierarchy (org owner > admin > member > guest; team owner/admin/member).
- `world.AllowedIn` — the single choke point for area entry; swapping its inputs for a centralized resolver upgrades every consumer at once.
- `ReloadMap` + `map_rev` — the propagation mechanism for live permission changes.
- `store.Office`/map persistence, `orgRef`/`wsRef` tenant scoping (foreign = 404), `auditOrg`, rate limiters, i18n + dialog/table UI patterns.

## 4. WebSocket & LiveKit reality check
- The office WS is a world protocol; **all privileged state is server-authoritative already** — the client sends intent (direction), the server validates positions against `AllowedIn`. There are no client-supplied room IDs or roles to distrust in the movement path.
- **LiveKit rooms are proximity conversation groups, not map areas**: the server picks the room name (`MediaPrefix` + group), issues short-TTL scoped tokens, and a reconciler removes unknown participants. A user who cannot enter a restricted area cannot stand in it, so area permissions transitively protect the conversation groups formed inside them. **No LiveKit change is required for room authorization** — documented, with one nuance: proximity radius can span a wall between two areas (pre-existing behavior, out of scope).

## 5. Security risks of the current state
- Access lists edited via raw map JSON with no targeted audit or permission scoping (a workspace admin can rewrite any room's list — acceptable per policy, but unaudited per-room).
- No way to grant time-safe moderation; "moderator" cannot be expressed.
- Stale worlds: a list edit that doesn't bump `map_rev` leaves live worlds enforcing old rules (currently only room CRUD bumps it).

## 6. Recommended architecture (smallest correct model)
- **One new table** `room_grants(office_id, area_id, user_id, role, granted_by, created_at)` with `role ∈ {owner, moderator, member, guest}`, UNIQUE(office_id, area_id, user_id), tenant-scoped through offices.org_id. Migration 013, additive.
- **One engine** in `internal/authz`: `RoomAccess(ctx, office, areaID, userID)` resolving enter/view/moderate/manage from (org role, team role, workspace admission, area mode, grants) — deny-by-default, single source of truth, consumed by REST, by the world via an injected resolver, and (no-op) by media.
- **Live propagation**: grant mutations bump `map_rev` (engine-side) so `reloadWorkspaceMap` refreshes running worlds — the existing mechanism, no new bus.
- Legacy `Access.Users` lists keep working (read as `member` grants at resolution time) so **existing rooms behave identically without a data migration**; the engine unifies both sources with documented precedence.

## 7. Backward-compatibility risks
- Changing `AllowedIn` inputs touches the hottest path (movement) — must stay allocation-free and semantically identical for non-granted rooms.
- Map editor and room CRUD must write through the same precedence rules to avoid dual-source drift.
- E2E `rooms`/`movement`/`admin` suites pin current behavior; any semantic change to open/members/admins modes would regress them — modes stay untouched.
