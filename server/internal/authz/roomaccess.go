package authz

import (
	"context"

	"tilework/internal/gamemap"
	"tilework/internal/store"
)

// RoomAccess is the centralized room-permission engine. REST handlers, the world resolver,
// and any future consumer all resolve through this one function: deny by default, room
// grants never broaden organization/team/workspace roles, workspace admins keep their
// existing authority. Legacy map-JSON access lists resolve as member grants so rooms
// created before Phase 6 behave identically.

// RoomPerms is the resolved capability set for one user in one room.
type RoomPerms struct {
	Enter    bool   `json:"enter"`
	View     bool   `json:"view"`
	Moderate bool   `json:"moderate"`
	Manage   bool   `json:"manage"`
	Role     string `json:"role"` // owner | moderator | member | guest | "" (workspace admins: "admin")
}

// grantRank orders room roles for actor-authority checks.
func grantRank(r string) int {
	switch r {
	case "owner":
		return 3
	case "moderator":
		return 2
	case "member", "guest":
		return 1
	}
	return 0
}

// WorkspaceRole resolves the caller's workspace role (admin|member|guest|"") using the
// same inputs the ws admission path proves: org role plus team role for team workspaces.
func WorkspaceRole(ctx context.Context, st *store.Store, orgID, teamID, userID int64) string {
	orgRole, err := st.OrgRole(ctx, orgID, userID)
	if err != nil {
		return "" // not a member (or worse): deny by default
	}
	if orgRole == "owner" || orgRole == "admin" {
		return "admin"
	}
	if orgRole == "guest" {
		return "guest"
	}
	if teamID > 0 {
		tr, err := st.TeamRole(ctx, orgID, teamID, userID)
		if err == nil && (tr == "owner" || tr == "admin") {
			return "admin" // team owners/admins manage their team's workspace
		}
	}
	return "member"
}

// RoomAccess resolves the permission set. wsRole comes from WorkspaceRole (or the cached
// value the world already holds). grants maps userId to room role for this area, merged
// from room_grants plus the legacy access list (read as member grants).
func RoomAccess(wsRole, areaMode string, areaUsers []int64, userID int64, grants map[int64]string, grantRole string) RoomPerms {
	p := RoomPerms{}
	switch wsRole {
	case "":
		return p // not a member of the organization: nothing
	case "admin":
		// workspace admins keep their established management authority over every room
		return RoomPerms{Enter: true, View: true, Moderate: true, Manage: true, Role: "admin"}
	case "guest":
		// organization guests: only explicit grants, never moderation or management
		if grantRole == "guest" || grantRole == "member" {
			return RoomPerms{Enter: true, View: true, Role: "guest"}
		}
		if grants == nil {
			// legacy lists never apply to guests (pre-Phase-6 behavior: list mode admitted
			// listed members; guests hold no workspace role that could be listed)
			return p
		}
		if g, ok := grants[userID]; ok && (g == "guest" || g == "member") {
			return RoomPerms{Enter: true, View: true, Role: "guest"}
		}
		return p
	}
	// wsRole == "member"
	switch areaMode {
	case "", gamemap.AccessOpen:
		p.View = true
		p.Enter = true
		p.Role = "member"
	case gamemap.AccessMembers:
		p.View = true
		p.Enter = true
		p.Role = "member"
	case gamemap.AccessAdmins, gamemap.AccessList:
		// restricted rooms: no view without a grant (deny by default)
	case gamemap.AccessOffice:
		if len(areaUsers) == 0 {
			// an unassigned office is open to everybody (world.AllowedIn semantics)
			p.View = true
			p.Enter = true
			p.Role = "member"
		}
	}
	// explicit grants (room_grants table) take precedence for restricted rooms
	if grantRole != "" {
		p.Role = grantRole
		p.View = true
		switch grantRole {
		case "owner":
			p.Enter, p.Moderate, p.Manage = true, true, true
		case "moderator":
			p.Enter, p.Moderate = true, true
		default: // member, guest
			p.Enter = true
		}
		return p
	}
	if g, ok := grants[userID]; ok && g != "" {
		// grant map path (used by the world resolver, which passes merged grants)
		p.Role = g
		p.View = true
		switch g {
		case "owner":
			p.Enter, p.Moderate, p.Manage = true, true, true
		case "moderator":
			p.Enter, p.Moderate = true, true
		default:
			p.Enter = true
		}
		return p
	}
	// legacy access list: read as a member grant (list mode) or office ownership
	for _, u := range areaUsers {
		if u == userID {
			p.Enter = true
			p.View = true
			p.Role = "member"
			if areaMode == gamemap.AccessOffice {
				// the assigned private office's holder is the room owner
				p.Role = "owner"
				p.Moderate, p.Manage = true, true
			}
			return p
		}
	}
	return p
}

// CanGrantRole reports whether an actor with the given room role ("" = none; "admin" =
// workspace admin) may assign the target role. Nobody grants above their own authority;
// nobody self-grants; moderators never mint moderators or owners.
func CanGrantRole(actorRole, targetRole string, actorIsTarget bool) bool {
	if actorIsTarget {
		return false
	}
	switch actorRole {
	case "admin":
		return true // workspace admins keep full authority
	case "owner":
		return grantRank(targetRole) <= 3
	case "moderator":
		return targetRole == "member" || targetRole == "guest"
	}
	return false
}

// CanModifyGrant reports whether the actor may change or remove the target's existing
// grant: moderators manage member/guest grants; owners manage moderators; workspace
// admins manage anything. The last-owner guard lives in the store transaction.
func CanModifyGrant(actorRole, targetCurrentRole string) bool {
	switch actorRole {
	case "admin":
		return true
	case "owner":
		return true
	case "moderator":
		return targetCurrentRole == "member" || targetCurrentRole == "guest"
	}
	return false
}
