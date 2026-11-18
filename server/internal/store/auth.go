package store

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Accounts: email+password credentials, one-time recovery codes and OAuth identities
// (GitHub, Google). Passwords are stored only as PBKDF2-HMAC-SHA256 hashes; recovery codes only
// as SHA-256 hashes. Nothing here ever logs or returns a hash.

var (
	ErrEmailTaken     = errors.New("email already registered")
	ErrWeakPassword   = errors.New("password must have 10 to 128 characters")
	ErrBadCredentials = errors.New("invalid email or password")
	ErrInvalidEmail   = errors.New("invalid email")
)

var emailRe = regexp.MustCompile(`^[a-zA-Z0-9.!#$%&'*+/=?^_` + "`" + `{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$`)

// ValidEmail normalises and bounds an address (lower case, at most 254 bytes).
func ValidEmail(e string) (string, bool) {
	e = strings.ToLower(strings.TrimSpace(e))
	if len(e) == 0 || len(e) > 254 || !emailRe.MatchString(e) {
		return "", false
	}
	return e, true
}

// Password hashing: PBKDF2-HMAC-SHA256 from the standard library (this repo adds no
// dependency for what the stdlib does). 600k iterations follows the current OWASP guidance.
const (
	pbkdf2Iter = 600000
	dkLen      = 32
	saltLen    = 16
)

// HashPassword derives a storable hash: pbkdf2$iter$salt$dk (base64url parts).
func HashPassword(pw string) (string, error) {
	salt := make([]byte, saltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	dk, err := pbkdf2.Key(sha256.New, pw, salt, pbkdf2Iter, dkLen)
	if err != nil {
		return "", err
	}
	return "pbkdf2$" + strconv.Itoa(pbkdf2Iter) + "$" +
		base64.RawURLEncoding.EncodeToString(salt) + "$" + base64.RawURLEncoding.EncodeToString(dk), nil
}

// verifyPassword recomputes the hash and compares in constant time. Unknown formats fail.
func verifyPassword(stored, pw string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2" {
		return false
	}
	iter, err := strconv.Atoi(parts[1])
	if err != nil || iter <= 0 || iter > 2_000_000 {
		return false
	}
	salt, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return false
	}
	want, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil || len(want) == 0 {
		return false
	}
	dk, err := pbkdf2.Key(sha256.New, pw, salt, iter, len(want))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(dk, want) == 1
}

// User is an account row (never leaves the store with its hashes).
type User struct {
	ID           int64
	Email        string
	Name         string
	Avatar       json.RawMessage
	passwordHash string
}

// CreateAccount registers an email+password account. It returns the five one-time
// recovery codes in clear exactly once; only their SHA-256 hashes are stored.
func (s *Store) CreateAccount(ctx context.Context, email, password, name string, avatar json.RawMessage) (int64, []string, error) {
	email, ok := ValidEmail(email)
	if !ok {
		return 0, nil, ErrInvalidEmail
	}
	if n := utf8.RuneCountInString(password); n < 10 || n > 128 {
		return 0, nil, ErrWeakPassword
	}
	hash, err := HashPassword(password)
	if err != nil {
		return 0, nil, err
	}
	codes, hashes, err := newRecoveryCodes()
	if err != nil {
		return 0, nil, err
	}
	hb, _ := json.Marshal(hashes)
	res, err := s.DB.ExecContext(ctx, `INSERT INTO users(name,avatar_json,created_at,email,password_hash,recovery_hashes) VALUES (?,?,?,?,?,?)`,
		name, string(avatar), time.Now().Unix(), email, hash, string(hb))
	if err != nil {
		if strings.Contains(err.Error(), "users.email") {
			return 0, nil, ErrEmailTaken
		}
		return 0, nil, err
	}
	id, _ := res.LastInsertId()
	return id, codes, nil
}

// AccountByEmail loads an account with its password hash for verification.
func (s *Store) AccountByEmail(ctx context.Context, email string) (*User, error) {
	email, ok := ValidEmail(email)
	if !ok {
		return nil, ErrBadCredentials
	}
	u := &User{}
	var avatar string
	err := s.DB.QueryRowContext(ctx, `SELECT id,name,avatar_json,password_hash FROM users WHERE email=?`, email).
		Scan(&u.ID, &u.Name, &avatar, &u.passwordHash)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.Email = email
	u.Avatar = json.RawMessage(avatar)
	return u, nil
}

// VerifyLogin checks credentials with a dummy derivation for unknown accounts so the
// response time does not reveal whether an email is registered.
func (s *Store) VerifyLogin(ctx context.Context, email, password string) (*User, error) {
	u, err := s.AccountByEmail(ctx, email)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			verifyPassword(dummyHash, password) // equalise timing; result discarded
			return nil, ErrBadCredentials
		}
		return nil, err
	}
	if u.passwordHash == "" || !verifyPassword(u.passwordHash, password) {
		return nil, ErrBadCredentials
	}
	return u, nil
}

// SetPasswordWithRecovery replaces the password, issues fresh recovery codes and revokes
// every existing session of the user (a reset must end stolen sessions too).
func (s *Store) SetPasswordWithRecovery(ctx context.Context, userID int64, password string) ([]string, error) {
	if n := utf8.RuneCountInString(password); n < 10 || n > 128 {
		return nil, ErrWeakPassword
	}
	hash, err := HashPassword(password)
	if err != nil {
		return nil, err
	}
	codes, hashes, err := newRecoveryCodes()
	if err != nil {
		return nil, err
	}
	hb, _ := json.Marshal(hashes)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash=?, recovery_hashes=? WHERE id=?`, hash, string(hb), userID); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id=?`, userID); err != nil {
		return nil, err
	}
	return codes, tx.Commit()
}

// ConsumeRecoveryCode spends one one-time code (SHA-256 compared in constant time).
func (s *Store) ConsumeRecoveryCode(ctx context.Context, userID int64, code string) bool {
	code = strings.ToLower(strings.TrimSpace(code))
	if len(code) < 6 || len(code) > 32 {
		return false
	}
	sum := sha256.Sum256([]byte(code))
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false
	}
	defer tx.Rollback()
	var raw string
	if err := tx.QueryRowContext(ctx, `SELECT recovery_hashes FROM users WHERE id=?`, userID).Scan(&raw); err != nil {
		return false
	}
	var hashes []string
	if json.Unmarshal([]byte(raw), &hashes) != nil {
		return false
	}
	keep := hashes[:0]
	found := false
	for _, h := range hashes {
		b, err := base64.RawURLEncoding.DecodeString(h)
		if err == nil && subtle.ConstantTimeCompare(b, sum[:]) == 1 {
			found = true
			continue
		}
		keep = append(keep, h)
	}
	if !found {
		return false
	}
	hb, _ := json.Marshal(keep)
	if _, err := tx.ExecContext(ctx, `UPDATE users SET recovery_hashes=? WHERE id=?`, string(hb), userID); err != nil {
		return false
	}
	return tx.Commit() == nil
}

// newRecoveryCodes returns five "xxxxx-xxxxx" codes and their base64 SHA-256 hashes.
func newRecoveryCodes() ([]string, []string, error) {
	const alphabet = "23456789abcdefghjkmnpqrstuvwxyz" // no 0,1,o,l,i: codes are retyped by hand
	codes, hashes := make([]string, 5), make([]string, 5)
	for i := range codes {
		raw := make([]byte, 10)
		if _, err := rand.Read(raw); err != nil {
			return nil, nil, err // never fall back to a deterministic code
		}
		c := make([]byte, 11)
		for j, v := range raw {
			if j == 5 {
				c[5] = '-'
			}
			c[j+(j/5)] = alphabet[int(v)%len(alphabet)]
		}
		codes[i] = string(c)
		sum := sha256.Sum256(c)
		hashes[i] = base64.RawURLEncoding.EncodeToString(sum[:])
	}
	return codes, hashes, nil
}

var dummyHash = func() string {
	h, _ := HashPassword("timing-equalizer-dummy")
	return h
}()

// OAuth identities: one provider account maps to exactly one user.

const (
	ProviderGithub = "github"
	ProviderGoogle = "google"
)

func validProvider(p string) bool { return p == ProviderGithub || p == ProviderGoogle }

// OAuthUser resolves a provider identity to its user, if already linked.
func (s *Store) OAuthUser(ctx context.Context, provider, providerAccountID string) (*User, error) {
	if !validProvider(provider) {
		return nil, ErrNotFound
	}
	u := &User{}
	var avatar string
	err := s.DB.QueryRowContext(ctx, `
SELECT u.id, u.email, u.name, u.avatar_json FROM oauth_accounts o JOIN users u ON u.id = o.user_id
WHERE o.provider = ? AND o.provider_account_id = ?`, provider, providerAccountID).
		Scan(&u.ID, &u.Email, &u.Name, &avatar)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.Avatar = json.RawMessage(avatar)
	return u, nil
}

// LinkOAuth attaches a provider identity to a user (idempotent for the same pair).
func (s *Store) LinkOAuth(ctx context.Context, provider, providerAccountID string, userID int64) error {
	if !validProvider(provider) {
		return ErrNotFound
	}
	if _, err := s.DB.ExecContext(ctx, `INSERT OR IGNORE INTO oauth_accounts(provider,provider_account_id,user_id,created_at) VALUES (?,?,?,?)`,
		provider, providerAccountID, userID, time.Now().Unix()); err != nil {
		return err
	}
	var got int64
	if err := s.DB.QueryRowContext(ctx, `SELECT user_id FROM oauth_accounts WHERE provider=? AND provider_account_id=?`,
		provider, providerAccountID).Scan(&got); err != nil {
		return err
	}
	if got != userID {
		return ErrConflict
	}
	return nil
}

var ErrConflict = errors.New("already linked to another account")

// ErrPasswordAccount means the verified email belongs to an account that signs in with a
// password. Provider identities are only ever linked to other verified providers, never onto
// a password account, so nobody can pre-register an address and capture a later OAuth sign-in.
var ErrPasswordAccount = errors.New("this email has a password account; sign in with it first")

// CreateOrLinkOAuth signs a provider identity in: reuse the linked user, else link by
// verified email (only onto accounts created by another verified provider), else create the
// account. Returns whether a new user was created.
func (s *Store) CreateOrLinkOAuth(ctx context.Context, provider, providerAccountID, email, name string, avatar json.RawMessage) (int64, bool, error) {
	if u, err := s.OAuthUser(ctx, provider, providerAccountID); err == nil {
		return u.ID, false, nil
	} else if !errors.Is(err, ErrNotFound) {
		return 0, false, err
	}
	email, ok := ValidEmail(email)
	if !ok {
		return 0, false, ErrInvalidEmail
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	var userID int64
	var existingHash string
	err = tx.QueryRowContext(ctx, `SELECT id, COALESCE(password_hash,'') FROM users WHERE email=?`, email).Scan(&userID, &existingHash)
	if errors.Is(err, sql.ErrNoRows) {
		res, ierr := tx.ExecContext(ctx, `INSERT INTO users(name,avatar_json,created_at,email) VALUES (?,?,?,?)`,
			name, string(avatar), time.Now().Unix(), email)
		if ierr != nil {
			return 0, false, ierr
		}
		userID, _ = res.LastInsertId()
	} else if err != nil {
		return 0, false, err
	} else if existingHash != "" {
		return 0, false, ErrPasswordAccount
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO oauth_accounts(provider,provider_account_id,user_id,created_at) VALUES (?,?,?,?)`,
		provider, providerAccountID, userID, time.Now().Unix()); err != nil {
		if strings.Contains(err.Error(), "oauth_accounts") {
			return 0, false, ErrConflict
		}
		return 0, false, err
	}
	return userID, true, tx.Commit()
}

// EnsureMember adds an existing user to an office (idempotent; the first member of an
// empty office becomes admin, an invite role wins, an existing role is kept).
func (s *Store) EnsureMember(ctx context.Context, officeID, userID int64, forceRole string) (string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var role string
	if err := tx.QueryRowContext(ctx, `SELECT role FROM memberships WHERE office_id=? AND user_id=?`, officeID, userID).Scan(&role); err == nil {
		return role, tx.Commit()
	} else if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM memberships WHERE office_id=?`, officeID).Scan(&n); err != nil {
		return "", err
	}
	role = "member"
	if n == 0 {
		role = "admin"
	}
	if forceRole != "" {
		role = forceRole
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO memberships(office_id,user_id,role,joined_at) VALUES (?,?,?,?)`, officeID, userID, role, time.Now().Unix()); err != nil {
		return "", err
	}
	return role, tx.Commit()
}

// FirstOfficeOfUser returns the office of the user's earliest membership, if any.
func (s *Store) FirstOfficeOfUser(ctx context.Context, userID int64) (int64, bool) {
	var id int64
	err := s.DB.QueryRowContext(ctx, `SELECT office_id FROM memberships WHERE user_id=? ORDER BY joined_at, office_id LIMIT 1`, userID).Scan(&id)
	return id, err == nil
}
