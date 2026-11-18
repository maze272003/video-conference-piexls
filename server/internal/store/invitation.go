package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

// Organization and team invitations. The raw token is a capability: only its SHA-256 is
// stored (hashToken), it appears exactly once (in the create response), and acceptance is
// one transaction that increments usage under a guarded UPDATE so concurrent acceptances
// can never exceed max_uses.

var (
	// ErrEmailMismatch reports an invitation addressed to a different account.
	ErrEmailMismatch = errors.New("this invitation was issued for a different email address")
	// ErrExpired reports an invitation past its expiration.
	ErrExpired = errors.New("this invitation has expired")
	// ErrExhausted reports an invitation whose uses are spent.
	ErrExhausted = errors.New("this invitation has no uses left")
	// ErrGone reports a revoked or already-accepted invitation.
	ErrGone = errors.New("this invitation is no longer valid")
	// ErrGuestTeam reports an attempt to give an organization guest a team membership.
	ErrGuestTeam = errors.New("organization guests cannot hold team memberships")
)

var roleRank = map[string]int{"guest": 0, "member": 1, "admin": 2, "owner": 3}

// Invitation is one row of org_invitations. ExpiresAt/uses decide "expired"/"exhausted"
// at read time; the status column only carries the explicit transitions.
type Invitation struct {
	ID           int64
	OrgID        int64
	TeamID       int64 // 0 = organization invitation
	InvitedEmail string
	InvitedBy    int64
	Role         string // intended organization role (team invitations mirror it on the team)
	Type         string // org | team | org_team
	MaxUses      int64
	Uses         int64
	Status       string // pending | accepted | revoked | expired (exhausted is derived)
	Message      string
	ExpiresAt    int64
	AcceptedAt   int64
	AcceptedBy   int64
	RevokedAt    int64
	RevokedBy    int64
	EmailSent    int64
	EmailError   string
	CreatedAt    int64

	// URLToken carries the raw capability back to the create/resend caller exactly once;
	// it is never stored or logged.
	URLToken string
}

func (i *Invitation) EffectiveStatus(now int64) string {
	if i.Status == "pending" && i.ExpiresAt <= now {
		return "expired"
	}
	if i.Status != "revoked" && i.Uses >= i.MaxUses {
		return "exhausted"
	}
	return i.Status
}

const invColumns = `id, org_id, COALESCE(team_id,0), COALESCE(invited_email,''), COALESCE(invited_by,0), role, type, max_uses, uses, status, message, expires_at, COALESCE(accepted_at,0), COALESCE(accepted_by,0), COALESCE(revoked_at,0), COALESCE(revoked_by,0), email_sent, COALESCE(email_error,''), created_at`

func scanInvitation(row interface{ Scan(...any) error }) (*Invitation, error) {
	i := &Invitation{}
	err := row.Scan(&i.ID, &i.OrgID, &i.TeamID, &i.InvitedEmail, &i.InvitedBy, &i.Role, &i.Type,
		&i.MaxUses, &i.Uses, &i.Status, &i.Message, &i.ExpiresAt, &i.AcceptedAt, &i.AcceptedBy,
		&i.RevokedAt, &i.RevokedBy, &i.EmailSent, &i.EmailError, &i.CreatedAt)
	if err != nil {
		return nil, err
	}
	return i, nil
}

// newToken returns 32 cryptographically random bytes as a URL-safe hex capability.
func newToken() (raw string, hash []byte, err error) {
	b := make([]byte, 32)
	if _, err = rand.Read(b); err != nil {
		return "", nil, err
	}
	raw = hex.EncodeToString(b)
	return raw, hashToken(raw), nil
}

// CreateInvitation inserts one invitation and returns the raw acceptance token (shown to
// the inviter exactly once). Team invitations validate the team belongs to the organization
// and keep the invited role within the inviter's grant (the handler gates permissions).
func (s *Store) CreateInvitation(ctx context.Context, orgID int64, teamID *int64, invType, email, role string, maxUses int64, ttl time.Duration, message string, inviterID int64) (string, *Invitation, error) {
	if invType != "org" && invType != "team" && invType != "org_team" {
		return "", nil, ErrInvalidRole
	}
	if _, ok := roleRank[role]; !ok {
		return "", nil, ErrInvalidRole
	}
	if maxUses < 1 {
		maxUses = 1
	}
	if ttl <= 0 {
		ttl = 14 * 24 * time.Hour
	}
	email = strings.ToLower(strings.TrimSpace(email))
	if invType != "org" && teamID == nil {
		return "", nil, ErrInvalidRole // a team invitation without a team is malformed
	}
	raw, hash, err := newToken()
	if err != nil {
		return "", nil, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback()
	if teamID != nil {
		var one int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM teams WHERE org_id=? AND id=? AND status='active'`, orgID, *teamID).Scan(&one); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return "", nil, ErrNotFound // a foreign team is indistinguishable from a missing one
			}
			return "", nil, err
		}
	} else if invType != "org" {
		return "", nil, ErrNotFound // team invitations need an existing team
	}
	now := time.Now().Unix()
	res, err := tx.ExecContext(ctx, `
INSERT INTO org_invitations(token_hash,org_id,team_id,invited_email,invited_by,role,type,max_uses,uses,status,message,expires_at,created_at)
VALUES (?,?,?,?,?,?,?,?,0,'pending',?,?,?)`,
		hash, orgID, teamID, email, inviterID, role, invType, maxUses, message, now+int64(ttl.Seconds()), now)
	if err != nil {
		return "", nil, err
	}
	id, _ := res.LastInsertId()
	if err := tx.Commit(); err != nil {
		return "", nil, err
	}
	inv, err := s.InvitationByID(ctx, orgID, id)
	if err != nil {
		return "", nil, err
	}
	return raw, inv, nil
}

func (s *Store) InvitationByID(ctx context.Context, orgID, id int64) (*Invitation, error) {
	i, err := scanInvitation(s.DB.QueryRowContext(ctx, `SELECT `+invColumns+` FROM org_invitations WHERE org_id=? AND id=?`, orgID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return i, err
}

// ListInvitations returns the organization's invitations, oldest last.
func (s *Store) ListInvitations(ctx context.Context, orgID int64, teamID *int64) ([]Invitation, error) {
	q := `SELECT ` + invColumns + ` FROM org_invitations WHERE org_id=?`
	args := []any{orgID}
	if teamID != nil {
		q += ` AND team_id=?`
		args = append(args, *teamID)
	}
	q += ` ORDER BY id`
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Invitation{}
	for rows.Next() {
		i, err := scanInvitation(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *i)
	}
	return out, rows.Err()
}

// RevokeInvitation flips a pending invitation to revoked (terminal).
func (s *Store) RevokeInvitation(ctx context.Context, orgID, id, by int64) error {
	res, err := s.DB.ExecContext(ctx, `
UPDATE org_invitations SET status='revoked', revoked_at=?, revoked_by=?
WHERE org_id=? AND id=? AND status='pending'`, time.Now().Unix(), by, orgID, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound // missing, already accepted, already revoked or expired
	}
	return nil
}

// MarkInvitationEmail records the outcome of one delivery attempt.
func (s *Store) MarkInvitationEmail(ctx context.Context, orgID, id int64, sent bool, mailErr string) error {
	flag := 0
	if sent {
		flag = 1
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE org_invitations SET email_sent=?, email_error=? WHERE org_id=? AND id=?`, flag, mailErr, orgID, id)
	return err
}

// AcceptInvitationToken consumes one use of a pending invitation for the given user in a
// single transaction: validates state, enforces the invited email, never lowers an existing
// role, establishes team membership for team invitations, increments usage atomically under
// a guarded UPDATE, and writes the audit trail plus notifications. The organization is
// resolved from the invitation row.
func (s *Store) AcceptInvitationToken(ctx context.Context, rawToken string, userID int64) (orgID, teamID int64, role string, err error) {
	hash := hashToken(rawToken)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, "", err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	inv, err := scanInvitation(tx.QueryRowContext(ctx, `SELECT `+invColumns+` FROM org_invitations WHERE token_hash=?`, hash))
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, "", ErrNotFound
	}
	if err != nil {
		return 0, 0, "", err
	}
	if inv.ExpiresAt <= now {
		return 0, 0, "", ErrExpired
	}
	if inv.Uses >= inv.MaxUses {
		return 0, 0, "", ErrExhausted
	}
	if inv.Status != "pending" {
		return 0, 0, "", ErrGone
	}
	if inv.InvitedEmail != "" {
		var email string
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(email,'') FROM users WHERE id=?`, userID).Scan(&email); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return 0, 0, "", ErrNotFound
			}
			return 0, 0, "", err
		}
		if strings.ToLower(strings.TrimSpace(email)) != inv.InvitedEmail {
			return 0, 0, "", ErrEmailMismatch
		}
	}
	// an existing member at or above the invited role confirms membership idempotently: no
	// use is spent (shared links cannot be drained by members clicking again), but team
	// enrollment below still runs so team invitations keep working for existing members
	var currentOrgRole string
	hasOrg := true
	err = tx.QueryRowContext(ctx, `SELECT role FROM organization_members WHERE org_id=? AND user_id=?`, inv.OrgID, userID).Scan(&currentOrgRole)
	if errors.Is(err, sql.ErrNoRows) {
		hasOrg = false
	} else if err != nil {
		return 0, 0, "", err
	}
	consume := !(hasOrg && roleRank[currentOrgRole] >= roleRank[inv.Role])
	var orgStatus string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM organizations WHERE id=?`, inv.OrgID).Scan(&orgStatus); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, 0, "", ErrNotFound
		}
		return 0, 0, "", err
	}
	if orgStatus != "active" {
		return 0, 0, "", ErrUnavailable
	}
	if consume {
		// consume one use atomically: the guarded UPDATE loses the race for the last use;
		// multi-use invitations only flip to 'accepted' when their last use is spent
		res, err := tx.ExecContext(ctx, `UPDATE org_invitations SET uses=uses+1, status=CASE WHEN uses+1>=max_uses THEN 'accepted' ELSE status END, accepted_at=COALESCE(accepted_at,?), accepted_by=CASE WHEN accepted_at IS NULL THEN ? ELSE accepted_by END WHERE id=? AND status='pending' AND uses<max_uses`, now, userID, inv.ID)
		if err != nil {
			return 0, 0, "", err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return 0, 0, "", ErrExhausted
		}
	}
	// the organization role granted by an invitation is capped at member for team invitations:
	// a team admin must never become an organization admin through a team invite
	orgRole := inv.Role
	if inv.Type != "org" {
		orgRole = "member"
	}
	var existing string
	exists := true
	err = tx.QueryRowContext(ctx, `SELECT role FROM organization_members WHERE org_id=? AND user_id=?`, inv.OrgID, userID).Scan(&existing)
	if errors.Is(err, sql.ErrNoRows) {
		exists = false
	} else if err != nil {
		return 0, 0, "", err
	}
	if consume && !exists {
		if _, err := tx.ExecContext(ctx, `INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?,?,?)`, inv.OrgID, userID, orgRole, now); err != nil {
			return 0, 0, "", err
		}
		role = orgRole
	} else if consume && roleRank[orgRole] > roleRank[existing] && existing != "owner" {
		if _, err := tx.ExecContext(ctx, `UPDATE organization_members SET role=? WHERE org_id=? AND user_id=?`, orgRole, inv.OrgID, userID); err != nil {
			return 0, 0, "", err
		}
		role = orgRole
	} else {
		role = existing // keep the higher role; owners are never downgraded
	}
	teamID = inv.TeamID
	if inv.Type != "org" && teamID > 0 {
		if role == "guest" || (exists && existing == "guest") {
			return 0, 0, "", ErrGuestTeam
		}
		var teamOrg int64
		if err := tx.QueryRowContext(ctx, `SELECT org_id FROM teams WHERE id=?`, teamID).Scan(&teamOrg); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return 0, 0, "", ErrNotFound
			}
			return 0, 0, "", err
		}
		if teamOrg != inv.OrgID {
			return 0, 0, "", ErrNotFound
		}
		var one int
		err = tx.QueryRowContext(ctx, `SELECT 1 FROM team_members WHERE team_id=? AND user_id=?`, teamID, userID).Scan(&one)
		if err == nil {
			var tr string
			_ = tx.QueryRowContext(ctx, `SELECT role FROM team_members WHERE team_id=? AND user_id=?`, teamID, userID).Scan(&tr)
			if roleRank[inv.Role] > roleRank[tr] && tr != "owner" {
				if _, err := tx.ExecContext(ctx, `UPDATE team_members SET role=? WHERE team_id=? AND user_id=?`, inv.Role, teamID, userID); err != nil {
					return 0, 0, "", err
				}
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return 0, 0, "", err
		} else {
			if _, err := tx.ExecContext(ctx, `INSERT INTO team_members(team_id,user_id,role,joined_at) VALUES (?,?,?,?)`, teamID, userID, inv.Role, now); err != nil {
				if !strings.Contains(err.Error(), "team_members") {
					return 0, 0, "", err // concurrent acceptance won the primary key: fine
				}
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(org_id,office_id,actor_id,action,target_id,target_name,detail,created_at) VALUES (?,NULL,?,'invitation.accept',?,?,?,?)`,
		inv.OrgID, userID, inv.ID, "", "email="+inv.InvitedEmail, now); err != nil {
		return 0, 0, "", err
	}
	if inv.InvitedBy > 0 {
		// the inviter may have been deleted (invited_by is ON DELETE SET NULL): a notification
		// is best-effort and must never roll back the membership
		_, _ = tx.ExecContext(ctx, `INSERT INTO notifications(org_id,user_id,kind,payload,created_at) SELECT ?,?,'invitation.accepted',?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=?)`,
			inv.OrgID, inv.InvitedBy, `{"invitationId":`+itoa(int(inv.ID))+`,"userId":`+itoa(int(userID))+`}`, now, inv.InvitedBy)
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, "", err
	}
	return inv.OrgID, teamID, role, nil
}

// RotateInvitationToken re-issues the capability of a PENDING invitation (the old link
// dies). Email resend uses this: raw tokens are never stored, so they cannot be re-sent.
func (s *Store) RotateInvitationToken(ctx context.Context, orgID, id int64) (string, error) {
	raw, hash, err := newToken()
	if err != nil {
		return "", err
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE org_invitations SET token_hash=? WHERE org_id=? AND id=? AND status='pending'`, hash, orgID, id)
	if err != nil {
		return "", err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return "", ErrNotFound
	}
	return raw, nil
}

// InvitationByToken loads one invitation by raw token (acceptance follow-up bookkeeping).
func (s *Store) InvitationByToken(ctx context.Context, rawToken string) (*Invitation, error) {
	i, err := scanInvitation(s.DB.QueryRowContext(ctx, `SELECT `+invColumns+` FROM org_invitations WHERE token_hash=?`, hashToken(rawToken)))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return i, err
}

// PreviewInvitation returns the public shape of an invitation by raw token (no email).
func (s *Store) PreviewInvitation(ctx context.Context, rawToken string) (orgName, teamName, role, inviter string, status string, expiresAt int64, err error) {
	inv, err := scanInvitation(s.DB.QueryRowContext(ctx, `SELECT `+invColumns+` FROM org_invitations WHERE token_hash=?`, hashToken(rawToken)))
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", "", "", 0, ErrNotFound
	}
	if err != nil {
		return "", "", "", "", "", 0, err
	}
	if err := s.DB.QueryRowContext(ctx, `SELECT name FROM organizations WHERE id=?`, inv.OrgID).Scan(&orgName); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", "", "", "", "", 0, ErrNotFound
		}
		return "", "", "", "", "", 0, err
	}
	if inv.TeamID > 0 {
		_ = s.DB.QueryRowContext(ctx, `SELECT name FROM teams WHERE id=?`, inv.TeamID).Scan(&teamName)
	}
	_ = s.DB.QueryRowContext(ctx, `SELECT name FROM users WHERE id=?`, inv.InvitedBy).Scan(&inviter)
	status = inv.EffectiveStatus(time.Now().Unix())
	return orgName, teamName, inv.Role, inviter, status, inv.ExpiresAt, nil
}
