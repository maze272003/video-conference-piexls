// Package authz is the single source of authorization truth: one context per request and one
// permission table. Handlers never hand-roll role checks, and a client can never talk itself
// into a role — every permission is derived from database memberships.
package authz

import (
	"context"
	"errors"

	"tilework/internal/store"
)

// Permission names. Platform-level permissions arrive with the superadmin phase; org and team
// scopes are strictly separate: an org owner can never touch another org, a team admin never
// leaves their team, and no org role implies platform rights.
type Perm string

const (
	PermOrgSettings Perm = "org.settings" // rename, slug, description, logo, join-request flag
	PermOrgMembers  Perm = "org.members"  // list and change member roles, remove members
	PermOrgInvite   Perm = "org.invite"   // mint organization invitations
	PermOrgTransfer Perm = "org.transfer" // transfer ownership (owner only)
	PermDeptManage  Perm = "dept.manage"  // create/edit departments and their admins
	PermTeamManage  Perm = "team.manage"  // create teams, archive, change team settings
	PermWsEdit      Perm = "ws.edit"      // create/duplicate/edit workspaces and their maps
	PermRoomEdit    Perm = "room.edit"    // create/rename/archive rooms in a workspace
	PermMapEdit     Perm = "map.edit"     // edit the office map (org admins by default; grantable per member)
)

var ErrNoOrg = errors.New("no active organization")

// Ctx is the resolved authorization context for one request.
type Ctx struct {
	UserID  int64
	Org     *store.Organization
	OrgRole string // owner | admin | member | guest
	MapEdit bool   // per-member office map-editor grant (organization_members.can_edit_map)
	st      *store.Store
}

// New resolves the context for a user inside an organization. Without a membership it fails
// with store.ErrNotFound; suspended or archived organizations refuse everything.
func New(ctx context.Context, st *store.Store, userID, orgID int64) (*Ctx, error) {
	role, mapEdit, err := st.OrgMemberInfo(ctx, orgID, userID)
	if err != nil {
		return nil, err
	}
	org, err := st.OrganizationByID(ctx, orgID)
	if err != nil {
		return nil, err
	}
	if org.Status != "active" {
		return nil, store.ErrUnavailable // suspended/archived: nothing is permitted
	}
	return &Ctx{UserID: userID, Org: org, OrgRole: role, MapEdit: mapEdit, st: st}, nil
}

// Can answers org-scoped permissions. Team-scoped checks go through TeamRole + CanManageTeam.
func (c *Ctx) Can(p Perm) bool {
	if c == nil || c.Org == nil || c.OrgRole == "" {
		return false
	}
	switch p {
	case PermOrgTransfer:
		return c.OrgRole == "owner"
	case PermOrgSettings, PermOrgMembers, PermOrgInvite, PermDeptManage, PermTeamManage:
		return c.OrgRole == "owner" || c.OrgRole == "admin"
	case PermWsEdit, PermRoomEdit:
		return c.OrgRole == "owner" || c.OrgRole == "admin" || c.OrgRole == "member"
	case PermMapEdit:
		// org admins by default; guests never; plain members only with the per-member grant.
		if c.OrgRole == "guest" {
			return false
		}
		return c.OrgRole == "owner" || c.OrgRole == "admin" || c.MapEdit
	}
	return false
}

// TeamRole resolves the user's role in one team of this org (ErrNotFound without one).
func (c *Ctx) TeamRole(ctx context.Context, teamID int64) (string, error) {
	return c.st.TeamRole(ctx, c.Org.ID, teamID, c.UserID)
}

// CanManageTeam: organization owners/admins manage every team of the org; team owners and
// admins manage only their own team.
func CanManageTeam(orgRole, teamRole string) bool {
	if orgRole == "owner" || orgRole == "admin" {
		return true
	}
	return teamRole == "owner" || teamRole == "admin"
}

// CanInviteTeam: organization admins or team owners/admins may mint team invitations.
func CanInviteTeam(orgRole, teamRole string) bool {
	return CanManageTeam(orgRole, teamRole)
}

// DeptRole resolves the user's role in one department of this org (ErrNotFound without one).
func (c *Ctx) DeptRole(ctx context.Context, deptID int64) (string, error) {
	return c.st.DeptRole(ctx, c.Org.ID, deptID, c.UserID)
}

// CanManageDepartment: organization owners/admins manage every department; department admins
// manage only their own.
func CanManageDepartment(orgRole, deptRole string) bool {
	if orgRole == "owner" || orgRole == "admin" {
		return true
	}
	return deptRole == "admin"
}

// MergeWorkspaceRole combines the legacy office membership role with the org/team-derived
// workspace role. Admin wins from either source (office promotions keep working); an org
// guest is restricted even if a legacy office row says otherwise.
func MergeWorkspaceRole(legacy, derived string) string {
	if derived == "guest" {
		return "guest" // an org guest is restricted even if a legacy office row says otherwise
	}
	if legacy == "admin" || derived == "admin" {
		return "admin"
	}
	if legacy == "member" || derived == "member" {
		return "member"
	}
	return legacy
}

// EffectiveWorkspaceRole maps org/team roles onto the world's binary admin|member contract:
// organization owners/admins and team owners/admins administer the workspace they enter.
func EffectiveWorkspaceRole(orgRole, teamRole string) string {
	if orgRole == "owner" || orgRole == "admin" || teamRole == "owner" || teamRole == "admin" {
		return "admin"
	}
	if orgRole == "guest" || (orgRole == "" && teamRole == "") {
		return "guest" // guests are not members: the world denies them members-only areas
	}
	return "member"
}
