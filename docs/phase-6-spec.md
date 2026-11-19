# Phase 6 Specification — Centralized Room Permissions

## 1. Permission model
**One engine**: `authz.RoomAccess(ctx, st, office *store.Office, areaID string, userID int64) RoomPerms` where
```go
type RoomPerms struct { Enter, View, Moderate, Manage bool; Role string } // role: owner|moderator|member|guest|""
```
Resolution order (deny-by-default; first match wins per capability):
1. **Suspended org / archived office / revoked membership** → nothing (workspace admission re-checked).
2. **Workspace admins** (org owner/admin, or team owner/admin of the workspace's team) → `Manage+Moderate+Enter+View` (existing policy preserved).
3. **Area mode** (`open`/`members`/`admins`): `Enter` per today's `AllowedIn` semantics using the workspace binary role — unchanged behavior.
4. **Grants** (`room_grants`, plus legacy `Access.Users` read as member-grants): `owner` → Moderate+Manage-room-config-within-limits; `moderator` → Moderate; `member`/`guest` → Enter for `list`/`office` areas (guest: Enter only, never Moderate/Manage).
5. `office` areas: assigned owner (legacy list or grant `owner`) = room owner.
Precedence: a room-level grant NEVER raises org/team/workspace roles; org owners/admins always retain management (documented exception, matches Phases 2–5 policy); explicit room restriction blocks lower roles but not workspace admins.

## 2. Matrix (excerpt — full truth is the engine's tests)
| Org role | Team role | Area mode | Grant | Enter | Moderate | Manage |
| --- | --- | --- | --- | --- | --- | --- |
| owner/admin | any | any | any | ✓ | ✓ | ✓ |
| member | — | open | — | ✓ | ✗ | ✗ |
| member | — | members | — | ✓ (ws member) | ✗ | ✗ |
| member | — | list/office | none | ✗ | ✗ | ✗ |
| member | — | list/office | member/guest | ✓ | ✗ | ✗ |
| member (team admin) | owner/admin | any (their team's ws) | any | ✓ | ✓ | ✓ |
| member | member | any | moderator | +Enter via mode | ✓ | ✗ |
| guest | — | any | none | ✗ (org guests restricted) | ✗ | ✗ |

## 3. Database — migration 013 (additive)
```sql
CREATE TABLE room_grants (
  id INTEGER PRIMARY KEY,
  office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  area_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','moderator','member','guest')),
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (office_id, area_id, user_id)
);
CREATE INDEX room_grants_lookup ON room_grants(office_id, area_id);
```
No backfill: legacy `Access.Users` lists resolve as `member` grants at read time (identical behavior, zero lockout risk). Team deletion NULLs office.team_id (existing FK) — grants survive, room stays org-scoped; org membership revocation fails closed via step 1.

## 4. API (existing conventions; foreign = 404)
- `GET  /api/orgs/{org}/workspaces/{ws}/rooms/{room}` → room + caller's `RoomPerms` + member list (View).
- `POST /api/orgs/{org}/workspaces/{ws}/rooms/{room}/members` `{userId, role}` — Moderate (member/guest) or Manage (owner/moderator roles); actor cannot grant above own authority; no self-grants; org members only.
- `DELETE …/rooms/{room}/members/{user}` — Moderate for member/guest targets; Manage for moderator/owner targets; last room-owner protected (Conflict) unless the actor is a workspace admin.
- `PATCH …/rooms/{room}/members/{user}` `{role}` — Manage; moderator cannot mint moderators/owners; never above actor.
- Grant mutations bump `map_rev` (engine) so `reloadWorkspaceMap` refreshes live worlds; every mutation audited (`room.member.add/remove/role` with actor+target).
- Room visibility stays the five existing modes (org-visible = open/members; team-restricted = any mode inside a team workspace, transitively; private/assigned = list/office) — no new enums.

## 5. World integration
`AllowedIn` keeps its signature but its caller passes a resolver-backed evaluation: the world gains an injected `RoomAllow func(areaID string, uid uint32, wsRole string) bool` (set by httpapi to the engine, cached per map revision). Movement/chat/etc. events need NO new per-event checks — server-authoritative movement already consults the resolver at the same points `AllowedIn` runs today. Permission changes propagate via map-rev bump + existing reload; revoked members are relocated out of restricted areas by the existing post-reload eviction path.

## 6. LiveKit (verified, no code change)
Tokens are proximity-group scoped (server-chosen name, 30 s TTL, reconciler). Area permissions transitively protect groups inside restricted areas because entry is movement-gated. Documented limitation: proximity radius can span a wall between areas (pre-existing); no change made, no revocation claims beyond the existing reconciler.

## 7. Frontend (existing design system)
WorkspacePage rooms section gains, when `perms.Manage||Moderate`: a members dialog per room (list + add-from-org-picker + role select + remove + confirm), role pills, permission overview line ("who can enter: …"), denied-action hiding, refresh after mutations. i18n keys, dialog via existing `Modal`, a11y labels; mobile-safe stacking.

## 8. Tests
- **Go**: engine matrix table (every org×team×mode×grant row), escalation attempts (moderator→owner, member self-grant, cross-team admin), last-owner protection, legacy-list equivalence, live propagation via map_rev bump, REST authz (404 foreign, 403 insufficient), suspended/archived/revoked fail-closed.
- **Browser** `room-permissions.mjs` (scenarios A–P): owner manages grants; moderator adds member but cannot mint moderator; member without grant blocked from private room (position unchanged server-side); grant removal evicts; cross-tenant room id 404; ws archival blocks; Phase 1–5 flows intact (via the full sweep).
- Stability: 5× consecutive runs + full 7-suite sweep; Gemini R1/R2.

## 9. Out of scope (documented)
Team join requests, WS pub/sub, email queue, new visibility enums, LiveKit changes, cross-wall proximity isolation, per-room chat audit.
