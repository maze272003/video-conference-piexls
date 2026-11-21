# OAuth re-login, admin authorization, and map-edit permission — brainstorm & plan (v4)

Status: **plan APPROVED by review** — GLM-5.3 (max thinking) round 4 verdict:
SATISFIED (§7). Implementation notes n4/m3/n5–n7 from that round are folded in.

---

## 1. Root-cause analysis (verified, file:line)

### Bug 1 — Google SSO re-login lands on a dead "Loading…" dashboard

`oauthCallback` (auth.go:289-348) calls only `startUserSession` + `bindFirstOffice` —
never `SwitchSessionOrg` (password login, auth.go:144-152, does both).
`FirstOfficeOfUser` (auth.go:396-401) reads only the legacy office `memberships`
table; workspace-enter users (`workspace.go:354-367`) never get one, so SSO sessions
keep `sessions.org_id = NULL`. `/api/me` (server.go:524-556) populates `activeOrg`
only when `se.OrgID != nil`. Client: `orgs.length > 0` routes to `phase:"org"`
(App.tsx:74-88); `OrgHome` returns early on an empty slug (OrgHome.tsx:46,53-55) →
`teams/workspaces/online` stay `null` → **"Loading…" forever**.

### Bug 2 — Org creator cannot save the office map (403 "admin only")

`PUT /api/map` inline gate `se.Role != "admin"` (server.go:612); `GET /api/admin/map`
via `adminSession` (admin.go:14-31). `se.Role` is the legacy office-memberships role
(`LookupSession`, store.go:271-294) — empty for multi-tenant sessions. The world role
is merged from org roles (`ws.go:63-84`, resolving from `office.OrgID`), hence
gate ≠ world.

### Bug 3 — Administration modal stuck on "Loading…" for an admin

`AdminDialog.tsx:41-177` drives the legacy endpoints (`/api/admin/members`,
`/api/admin/invites`, `POST /api/invites`, `/api/admin/audit`, `/api/admin/announce`),
all gated by `adminSession` (admin.go:14-31). Org admins without a legacy office
membership get 403 everywhere; the dialog toasts the error but leaves `rows = null`
→ "Loading…" forever (AdminDialog.tsx:60-61,86).

Shared root: **the legacy single-office role model still gates the admin/map surface
while the world and dashboard use org authz.**

---

## 2. Brainstorm — options and verdicts (unchanged verdicts from v2)

Bug 1: **1A** OAuth mirrors login (chosen; `SwitchSessionOrg` nulls `office_id`, but
the fresh OAuth session has none yet — `bindFirstOffice` runs after) + **1B** `/api/me`
write-once heal + enrichment (chosen; scoped per §3.1) + **1C** client `replaceState`
guard (chosen; scoped per §3.4). 1D/1E rejected (v2).

Bugs 2+3: **2B (chosen, revised)** — single client surface `/api/admin/*` with a
server-side branch (round-1 finding 2; zero client churn; `admin_test.go` and
`e2e/admin.mjs` keep passing). 2A (role sync at lookup) and 2D (force legacy join)
rejected; 2C (delete legacy family) deferred with an annotation.

Permission: **P1 `PermMapEdit`** with `organization_members.can_edit_map`
(migration 014). P2 deferred; P3 rejected.

---

## 3. Implementation plan (v3)

### 3.1 Server — OAuth org binding (bug 1)

- `auth.go` `oauthCallback`: after `startUserSession`, mirror login —
  `FirstOrgOfUser` → `SwitchSessionOrg(ctx, tok, firstOrg, uid)` (the fresh session
  has no office yet, so its `office_id = NULL` semantics lose nothing), then the
  existing `bindFirstOffice`.
- `server.go` `me`: **scoped write-once heal** when `se.OrgID == nil && len(orgs) > 0`:
  - Eligibility: fire only when `se.OfficeID == nil` **or** the bound office is
    org-less (`offices.org_id` NULL/0), and only when the target org is **active**
    (`OrganizationsForUser` includes suspended orgs; `SwitchSessionOrg` refuses
    non-active — the heal matches that rule, otherwise a suspended org would lock its
    admins out of the legacy surface).
  - Target org: `FirstOrgOfUser` (earliest `joined_at`) — the same org password login
    picks (round-2 finding N7: one pick rule for both paths).
  - Write: `BindSessionOrg(ctx, tok, orgID)` — new store func,
    `UPDATE sessions SET org_id=? WHERE token_hash=? AND org_id IS NULL`
    (never touches `office_id`; NULL→value only).
  - Then run the existing enrichment block (`OrganizationByID` + onboarding fields)
    so `activeOrg` carries `onboardingDone/onboardingStep/status`.
  - **Why this scope is safe for the legacy population (round-2 N1):** the
    anonymous-join bootstrap admin and dev/demo joiners are **office-bound** sessions
    whose office belongs to an org (`EnsureOffice` backfills `offices.org_id`), so
    `se.OfficeID != nil` with a non-org-less office → **the heal does not fire** →
    their sessions stay org-less → §3.2 routes them to the legacy branch →
    `admin_test.go` and `e2e/admin.mjs` keep passing, verbatim. Bug 1's population is
    office-unbound (SSO users with no `memberships` rows are never office-bound), so
    the scoped heal fully serves them. A pinned Go test enforces this (§4.9).
  - Suspended-org edge: with the heal skipped, `activeOrg` stays null; `routeMe`'s
    1C guard lands the user on that org's dashboard whose fetches 403 → the §3.4
    error states render (explicit, not eternal Loading). Accepted; suspending an org
    necessarily degrades its members' dashboards.

### 3.2 Server — org-authz admin surface (bugs 2+3): single client surface, server-side branch

`AdminDialog.tsx` keeps every endpoint it uses today. Branch predicates — **defined
once, by handler scope** (round-2 finding N2; the two round-2 statements are merged
here and §2's contradictory bullet is deleted):

- **Org-scope handlers** (members list/change/remove, invites list/create/revoke,
  audit list): branch on `se.OrgID != nil` → **org branch** (org tables, org authz);
  `se.OrgID == nil` → **legacy branch** (office tables, `se.Role == "admin"`,
  office-bound required). These handlers never dereference `se.OfficeID`
  (round-1 finding 3): org-branch audit writes use `auditOrg` (org.go:291, office 0).
- **Office-scope handlers** (announce, `getFullMap`, `putMap`): require
  `se.OfficeID != nil` → else 400 `{"error":"no office"}`. Authorization uses the
  **same merged workspace-admin role the world computes** (`ws.go:71-84`):
  `merged = MergeWorkspaceRole(se.Role, EffectiveWorkspaceRole(OrgRole(user,
  office.OrgID), TeamRole(office.TeamID)))`, with the org terms participating only when
  `office.OrgID > 0` — when NULL/0 the merge is skipped entirely and `merged =
  se.Role` (the legacy shape; literalizing "empty org terms" into
  `EffectiveWorkspaceRole("","")` would yield "guest" and demote every legacy
  office admin — do not do that). Then: announce requires merged admin;
  `putMap` and `getFullMap` require merged admin **or** (org member + `can_edit_map`
  via `OrgMemberInfo`) — a flag-granted member must be able to LOAD the editor. This restores gate ≡ world exactly (round-3 M1):
  office-promoted admins keep their rights on org-backed offices (the regression
  population), team owners/admins gain map+announce consistently with their world
  role, org admins keep both, plain members need the grant — and the session's
  active org is never the authority over a foreign org's office (round-1 finding 4
  stays closed: authority is the office's own org and memberships).
- **Org member-management store surface (new — round-1 finding 7, explicit):**
  - `SetOrgMemberRole(ctx, orgID, userID, role)` — transaction: no-op when equal;
    refuses demoting the **last administrator** (count remaining owner/admin inside
    the transaction; 409), mirroring the office guard (store/admin.go:46-80).
  - `RemoveOrgMember(ctx, orgID, userID)` — transaction: refuses the last
    administrator; deletes the `organization_members` row; clears `can_edit_map`;
    **deletes the member's sessions bound to that org AND to that org's offices**
    (`DELETE FROM sessions WHERE user_id=? AND (org_id=? OR office_id IN (SELECT id
    FROM offices WHERE org_id=?))` — round-2 finding N3: a surviving session would
    reconnect into `CanJoinWorkspace` = false with no removal notice; after deletion
    `/api/me` returns `authenticated:false` and the client shows the removal notice,
    mirroring office `RemoveMember`, store/admin.go:105); the handler then evicts connected sockets by iterating the org's offices with
    the existing `evict` pattern (admin.go:132-134 family — `evict` takes one
    office id, so the loop covers each office).
  - `OrgMembersFull(ctx, orgID)` — the existing `OrganizationMembers` query extended:
    `joined_at`, `can_edit_map`, **guest rows included** (the Administration table is
    the management surface; the dashboard's read-only list keeps its own filtering).
  - `OrgAuditList(ctx, orgID, limit)` — new read; selects the **same columns as the
    legacy `ListAudit`** (actor, action, target, detail, timestamp — round-2 N5:
    `detail` never carries message text, invariant 9 intact) so the Activity tab's
    `admin.audit.*` i18n rendering works; org-branch mutations reuse the legacy
    action names (`member.role`, `member.remove`, `invite.create`, `invite.revoke`).
- **Per-handler behavior:**
  - members: org branch → `OrgMembersFull` + `SetOrgMemberRole`/`RemoveOrgMember`;
    response `{members: [{id, name, role, joinedAt, canEditMap}], you}` — the dialog
    keys/PATCHes/DELETEs on `m.id` and hides self-removal via `you`; the org branch
    keeps the legacy self-removal guard (DELETE on the caller's own id → 409).
    Rendering rules (round-2 N6): `owner` rows show an owner badge with no select;
    `guest` rows show the role with no select and no editor checkbox;
    `admin`/`member` rows get the role select + the editor checkbox.
  - invites: org branch → org invitations store funcs, **create included**:
    `POST /api/invites` branches server-side (round-2 brainstorm, adopted — the
    `surface` flag is dropped): org branch maps the dialog body
    `{role, maxUses, hours, email?}` → org invitation
    (`{type:"org", email?, role, maxUses, ttlDays: max(1, ceil(hours/24))}`,
    invitation.go `createInvitation`) and returns the org invite link; legacy branch
    verbatim. List/revoke map rows into the dialog's shape with an explicit status
    translation (round-2 N4): org `pending → active` (Reveal/Revoke available),
    `revoked → revoked`, `expired → expired`, `exhausted → exhausted`,
    `accepted → omitted` from the list; the create form maps `hours → ttlDays`
    and hides nothing else. Create-path branching lives inside `POST /api/invites` —
    the dialog has exactly one create call.
  - audit: org branch → `OrgAuditList` (same columns as the legacy `ListAudit`:
    actor, action, target, detail, timestamp — invariant 9 intact); legacy verbatim.
    Org-branch mutations reuse the legacy action names plus `member.mapedit` for the
    flag change (i18n `admin.audit.member.mapedit`; one audit row per mutation — a
    PATCH changing role **and** flag writes two rows). Office-scoped writes (map,
    announce) file their rows under the **office's org**
    (`Audit(org=office.OrgID, office=office.ID)`), never the session's active org.
  - announce/map: office-scope rules above (`no office` 400; office-org authz).
- **PATCH `/api/admin/members/{id}`** body `{role?, canEditMap?}` (round-2 N8): the
  role is applied first and the flag is validated against the **target** role
  (`{role:"guest", canEditMap:true}` → 400); the legacy branch rejects
  `canEditMap` with 400 (never silently ignored); both mutations audit-recorded;
  last-administrator 409 comes from the store transaction.

### 3.3 Server — the `map.edit` permission (P1)

- Migration `014_map_edit.sql` (embedded, transactional runner — 013 precedent):
  `ALTER TABLE organization_members ADD COLUMN can_edit_map INTEGER NOT NULL DEFAULT 0;`
  `DEFAULT 0` is a no-op for existing rows (owner/admin derive the permission by role).
- `authz`: `PermMapEdit Perm = "map.edit"`; new loader `OrgMemberInfo(ctx, orgID,
  userID) (role string, canEditMap bool)` (the existing `OrgRole` returns a string
  only — round-1 finding 11); `Can(PermMapEdit)`: org owner/admin → true; member with
  the flag → true; **guest → false even with the flag** (guest restriction lives in
  `authz.go:105-135`, `Can` at 57-77 — round-2 N9 line-ref correction).
- Grant lifecycle: PATCH refuses `canEditMap:true` for guest rows; demotion to guest
  clears the flag; both audit-recorded. A flag change is **not** evicted — `PUT
  /api/map` re-authorizes per request, so revocation is immediately effective
  server-side; the editor button refreshes on the next hello (documented).
- Hello plumbing: `world.UserInfo` gains `MapEdit bool` (ws.go computes it from the
  same office-org authz); hello emits **top-level `mapEdit: true`** next to `role`
  (round-1 finding 12: `cfg` is per-office static config). `net/protocol.ts` +
  `docs/protocol.md` updated in the same change.

### 3.4 Client

- `App.tsx` `routeMe`: empty-slug guard via `history.replaceState` to
  `/organizations/{orgs[0].slug}` — skipped when the pathname is already under
  `/organizations/` or `?join=1` is active (the escape's empty-slug OrgPage is
  deliberate). No `pushState` inside `routeMe` (popstate ping-pong, round-1 finding 6).
- `OfficeScreen`: editor button condition = server truth `hello.mapEdit`; Admin
  button stays the org-merged `role === "admin"`.
- `AdminDialog`: **endpoints unchanged**. Members tab: owner/guest/admin rendering
  rules (§3.2), `canEditMap` checkbox on admin/member rows. Invites tab: the status
  translation table + the hours input mapped to `ttlDays` for org rows (§3.2). Error responses (403/400)
  render explicit copy with a close path instead of eternal "Loading…" (bug 3's
  second half).
- `i18n.ts`: `admin.mapEditor`, `admin.noOffice`, `admin.noAccess`, `admin.audit.member.mapedit`,
  `admin.resultsCount`-style additions; `invite.status.pending` already exists
  (OrgHome uses it) — reused for the org status mapping.

### 3.5 Compatibility

- Org-less office admins (bootstrap/dev/demo) → legacy branch, office data verbatim —
  pinned by a new Go test and covered end-to-end by the existing `e2e/admin.mjs`.
- Org-bound admins (bug reporters) → org branch.
- Client ships with the server (same deploy); response shapes are identical per
  branch by construction (mapping in §3.2).
- Suspended-org members: heal skipped (§3.1) → legacy/unbound behavior; dashboards
  degrade to explicit error states. Accepted.
- The server-side branch is annotated as transitional: the legacy path is removed
  once org-less office admins are gone (dev/demo may keep it indefinitely).

## 4. Test plan (red-first where behavior changes)

- **Go `auth_test.go`** (OAuth harness: reuse the existing fake-provider pattern if
  present, else add an httptest provider — `oauthExchange`/`oauthProfile` are
  server-injected):
  1. OAuth callback for an org member without a legacy office row → session `org_id`
     bound (bug 1; red today).
  2. `/api/me` heal: `org_id = NULL` session reports enriched `activeOrg`; the
     session row's `org_id` is set after the call.
  3. Heal scoping (round-2 N1): a bootstrap-admin-style session (office bound, office
     in an org) is **not** healed (stays org-less → legacy admin surface intact);
     a suspended-org member is not healed.
  4. Mid-onboarding heal: `onboardingDone=false` → `activeOrg.onboardingDone=false`
     present (round-1 finding 5).
- **Go `admin_test.go` additions:**
  5. Legacy regression: anonymous-join admin (org-less session) still lists members,
     saves the map, reads audit (pins round-1 finding 1; round-2 N1 pin).
  6. Org admin without legacy membership: members list 200, role change 200, remove
     200 (+ last-administrator 409), audit read 200 with legacy action names,
     announce 200 when office bound / 400 when not (round-1 finding 3).
  7. Cross-org: session org B + office of org A → map/announce authorized only via
     the office's own membership role, never via org B (round-1 finding 4).
  8. `can_edit_map`: member without grant → `PUT /api/map` 403; grant → 200; revoke
     → 403; guest + flag → PATCH 400 and map denied; `{role:"guest",
     canEditMap:true}` in one PATCH → 400 (round-2 N8); legacy branch
     `canEditMap` → 400.
  9. `announce` by a plain member → 403 in both branches.
  10. Removal: removed org member's `/api/me` → `authenticated:false`
      (round-2 finding N3).
- **Store:** migration 014 round-trip; `SetOrgMemberRole` last-administrator 409;
  `RemoveOrgMember` clears the flag + deletes org/offices-bound sessions.
- **e2e:** extend an admin scenario — password signup → wizard → workspace enter →
  Administration modal lists org members, toggles `canEditMap`, map save 200 for the
  granted member, 403 + explicit error for the ungranted member; an org invitation
  created through the dialog is accepted end-to-end by a second account (round-2 N4);
  removed member lands on the join screen with the removal notice (round-2 N3).
  Real Google OAuth stays out of e2e; binding is covered by the Go harness.
- **Client:** `tsc`, `lint-web`, build; manual matrix: password vs Google SSO login
  (dev), owner/admin/member/granted-member, mid-wizard SSO session.

## 5. Risks

- Audit read columns identical to the legacy list (invariant 9 — no message text;
  `detail` never carries it).
- The dual branch is annotated transitional debt; removed when org-less office admins
  are gone (dev/demo may keep it indefinitely — sandbox modes).
- `hello` payload change: `net/protocol.ts` + `docs/protocol.md` updated together.

## 6. Out of scope

Workspace-scoped editor grants (P2); OAuth linking policy (`ErrPasswordAccount`
refusal stays); deleting the legacy endpoint family (annotated, not deleted).

## 7. Review log

- Round 1 (glm-5.3, max thinking): **NOT SATISFIED** — root causes CONFIRMED; findings
  F1-F8 + F9-F14 (dual-accept rejected anonymous-join admins; client rewiring broke
  the org-less admin; nil-OfficeID derefs; session-org authority over foreign offices;
  1B missing enrichment; routeMe pushState ping-pong + `?join=1`; org member-management
  surface is new work; legacy suites must keep passing; minors). v2 adopted: single
  client surface with server-side branch, resource-org authz, nil-office 400s, heal +
  enrichment, replaceState guard, explicit org member-management store surface.
- Round 2 (glm-5.3, max thinking): **NOT SATISFIED (narrow)** — F1-F7, F9-F14
  CONFIRMED-RESOLVED; F8's "keeps passing" claim falsified by the unscoped heal
  (N1 blocker), branch predicate stated contradictorily (N2 major),
  `RemoveOrgMember` kept sessions alive against the client's removal contract
  (N3 major), plus N4-N9 minors. **v3 applied:** heal scoped to office-unbound or
  org-less-office sessions and active orgs only, target = `FirstOrgOfUser` (N1, N7);
  one branch predicate — org-scope handlers branch on `se.OrgID != nil`,
  office-scope handlers resolve the office's org unconditionally (N2, plus the
  reviewer's simplification adopting the world's own rule); `RemoveOrgMember`
  deletes org-bound and offices-bound sessions in the transaction (N3); invites
  status translation + create mapping with branching inside `POST /api/invites`
  (N4, `surface` flag dropped); `OrgAuditList` selects the legacy columns and
  org mutations reuse legacy action names (N5); owner/guest rendering rules (N6);
  PATCH body validated against the target role, legacy branch rejects the flag
  (N8); `authz.go:105-135` ref corrected (N9); tests added for every rule above.

- Round 3 (glm-5.3, max thinking): **NOT SATISFIED (narrow)** — N1-N9 all
  CONFIRMED-RESOLVED against the code (heal scoping verified safe for the
  bootstrap/dev/demo populations; branch predicates stated once per scope; removal
  transaction deletes org- and offices-bound sessions; ordering safe — a
  reconnecting socket between commit and evict is cut by the ws admission re-check).
  New: M1 major — the office-scope gate dropped the admin sources the world keeps
  (office-promoted admins on org-backed offices = regression; team owners/admins
  unfixed analog) → office-scope authorization now uses the world's own merged
  workspace-admin rule (MergeWorkspaceRole over se.Role + org role + team role),
  with `can_edit_map` as the member arm for map edit; m1 (org members response
  `{members, you}` with `id` keys + self-removal guard), m2 (`member.mapedit`
  audit action + i18n, one row per mutation, office-scoped rows under the office's
  org), n1 (audit rows under the office's org), n2 (eviction iterates the org's
  offices), n3 (hours wording aligned). All applied.

- Round 4 (glm-5.3, max thinking): **SATISFIED** — M1 RESOLVED (merged-rule clause
  verified code-faithful against MergeWorkspaceRole/EffectiveWorkspaceRole and the
  ws.go computation; office-promoted admins protected; team owners/admins consistent;
  cross-org escalation hunt found no path), m1/m2/n1-n3 tidied. One-line
  implementation notes folded in: merge skipped entirely when office.OrgID is NULL/0
  (n4), getFullMap follows putMap's rule (m3), admin.audit.member.mapedit added to
  the i18n list (n5), title metadata refreshed (n6), adminLim wiring kept when
  swapping the gate (n7). **Review loop closed after 4 rounds — implementation may
  start on the full plan.**
