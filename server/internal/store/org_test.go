package store

import (
	"context"
	"errors"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func newOrgStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func orgUser(t *testing.T, s *Store, name string) int64 {
	t.Helper()
	res, err := s.DB.Exec(`INSERT INTO users(name,avatar_json,created_at) VALUES (?,'{}',?)`, name, time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	id, _ := res.LastInsertId()
	return id
}

func TestCreateOrganizationAndMembership(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	uid := orgUser(t, s, "Ana")

	org, err := s.CreateOrganization(ctx, "acme", "Acme Corporation", "desc", "", uid)
	if err != nil {
		t.Fatal(err)
	}
	if org.Slug != "acme" || org.Status != "active" {
		t.Fatalf("org: %+v", org)
	}
	if role, err := s.OrgRole(ctx, org.ID, uid); err != nil || role != "owner" {
		t.Fatalf("creator must be owner: %q %v", role, err)
	}

	if _, err = s.CreateOrganization(ctx, "acme", "Other", "", "", uid); err != ErrSlugTaken {
		t.Fatalf("duplicate slug must be ErrSlugTaken, got %v", err)
	}
	if _, err = s.CreateOrganization(ctx, "api", "API", "", "", uid); err != ErrInvalidSlug {
		t.Fatalf("reserved slug must be ErrInvalidSlug, got %v", err)
	}
	if _, err = s.CreateOrganization(ctx, "x", "X corp", "", "", uid); err != ErrInvalidSlug {
		t.Fatalf("too-short slug must be ErrInvalidSlug, got %v", err)
	}

	orgs, err := s.OrganizationsForUser(ctx, uid)
	if err != nil || len(orgs) != 1 || orgs[0].Role != "owner" || orgs[0].Slug != "acme" {
		t.Fatalf("orgs for user: %+v %v", orgs, err)
	}
}

func TestSwitchSessionOrgRequiresMembership(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	owner := orgUser(t, s, "Owner")
	stranger := orgUser(t, s, "Stranger")
	org, err := s.CreateOrganization(ctx, "acme", "Acme", "", "", owner)
	if err != nil {
		t.Fatal(err)
	}
	tok, err := s.CreateAccountSession(ctx, stranger, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SwitchSessionOrg(ctx, tok, org.ID, stranger); err != ErrNotFound {
		t.Fatalf("a non-member must not switch: %v", err)
	}
	tok2, _ := s.CreateAccountSession(ctx, owner, time.Hour)
	if err := s.SwitchSessionOrg(ctx, tok2, org.ID, owner); err != nil {
		t.Fatal(err)
	}
	se, err := s.LookupSession(ctx, tok2)
	if err != nil || se.OrgID == nil || *se.OrgID != org.ID || se.OrgRole != "owner" {
		t.Fatalf("session org context: %+v %v", se, err)
	}
}

func TestUpdateOrganizationSlugScope(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	uid := orgUser(t, s, "A")
	org, err := s.CreateOrganization(ctx, "acme", "Acme", "", "", uid)
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.CreateOrganization(ctx, "beta", "Beta", "", "", uid)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateOrganization(ctx, org.ID, nil, nil, nil, &other.Slug, nil); err != ErrSlugTaken {
		t.Fatalf("cross-org slug conflict must be ErrSlugTaken: %v", err)
	}
	newSlug := "acme-corp"
	updated, err := s.UpdateOrganization(ctx, org.ID, nil, nil, nil, &newSlug, nil)
	if err != nil || updated.Slug != "acme-corp" {
		t.Fatalf("slug update: %+v %v", updated, err)
	}
	if o, err := s.OrganizationBySlug(ctx, "acme-corp"); err != nil || o.ID != org.ID {
		t.Fatalf("renamed org resolvable by new slug: %v", err)
	}
	flag := true
	if _, err := s.UpdateOrganization(ctx, org.ID, nil, nil, nil, nil, &flag); err != nil {
		t.Fatal(err)
	}
	if o, _ := s.OrganizationByID(ctx, org.ID); !o.AllowJoinRequests {
		t.Fatal("allow_join_requests not applied")
	}
}

// pre008DB reproduces a database in the pre-tenancy shape: migrations 001..006 verbatim
// (pre007) plus the 007 accounts migration read from the embedded files, so the fixture
// cannot drift from the real migrations.
func pre008DB(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(pre007); err != nil {
		t.Fatal(err)
	}
	seven, err := migrationsFS.ReadFile("migrations/007_accounts.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(string(seven)); err != nil {
		t.Fatal(err)
	}
	return db
}

// TestTenancyMigrationUpgradesAnExistingDatabase seeds live pre-008 data, runs store.Open
// (applying migration 008) and verifies every backfill: default organization, owner
// promotion, office/session org scope, workspace positions, and the audit rebuild.
func TestTenancyMigrationUpgradesAnExistingDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db := pre008DB(t, path)
	now := time.Now().Unix()
	stmts := []struct {
		q    string
		args []any
	}{
		{`INSERT INTO schema_migrations(version, applied_at) VALUES (1,?),(2,?),(3,?),(4,?),(5,?),(6,?),(7,?)`, []any{now, now, now, now, now, now, now}},
		{`INSERT INTO offices(id,slug,name,map_json,created_at) VALUES (7,'default','Old Office','{}',?)`, []any{now}},
		{`INSERT INTO users(id,name,avatar_json,created_at,email,password_hash) VALUES (11,'Ana','{}',?,'ana@x.co','pbkdf2$600000$c2FsdA$aGFzaA'), (12,'Bob','{}',?,NULL,NULL), (13,'Cid','{}',?,NULL,NULL)`, []any{now, now, now}},
		{`INSERT INTO memberships(office_id,user_id,role,joined_at,last_x,last_y) VALUES (7,11,'admin',?,10.5,20.25), (7,12,'admin',?,NULL,NULL), (7,13,'member',?,NULL,NULL)`, []any{now, now + 1, now + 2}},
		{`INSERT INTO sessions(token_hash,user_id,office_id,created_at,expires_at) VALUES (?,11,7,?,?)`, []any{hashToken("legacy-token"), now, now + 3600}},
		{`INSERT INTO audit_log(office_id,actor_id,action,target_name,created_at) VALUES (7,11,'map.update','old map',?)`, []any{now}},
	}
	for i, st := range stmts {
		if _, err := db.Exec(st.q, st.args...); err != nil {
			db.Close()
			t.Fatalf("seed %d: %v", i, err)
		}
	}
	db.Close()

	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()

	org, err := s.OrganizationBySlug(ctx, "default")
	if err != nil {
		t.Fatalf("default organization missing: %v", err)
	}
	// role promotion: earliest admin -> owner, later admin -> admin, member -> member
	for uid, want := range map[int64]string{11: "owner", 12: "admin", 13: "member"} {
		if role, err := s.OrgRole(ctx, org.ID, uid); err != nil || role != want {
			t.Fatalf("user %d role: %q %v (want %s)", uid, role, err, want)
		}
	}
	var officeOrg sql.NullInt64
	if err := s.DB.QueryRow(`SELECT org_id FROM offices WHERE id=7`).Scan(&officeOrg); err != nil || !officeOrg.Valid || officeOrg.Int64 != org.ID {
		t.Fatalf("office org backfill: %v %v", officeOrg, err)
	}
	se, err := s.LookupSession(ctx, "legacy-token")
	if err != nil || se.OrgID == nil || *se.OrgID != org.ID || se.OrgRole != "owner" {
		t.Fatalf("legacy session org: %+v %v", se, err)
	}
	var x sql.NullFloat64
	if err := s.DB.QueryRow(`SELECT x FROM workspace_positions WHERE office_id=7 AND user_id=11`).Scan(&x); err != nil || !x.Valid || x.Float64 != 10.5 {
		t.Fatalf("workspace positions: %v %v", x, err)
	}
	var auditOrg, auditOffice sql.NullInt64
	if err := s.DB.QueryRow(`SELECT org_id, office_id FROM audit_log WHERE action='map.update'`).Scan(&auditOrg, &auditOffice); err != nil {
		t.Fatalf("audit copy: %v", err)
	}
	if !auditOffice.Valid || auditOffice.Int64 != 7 || !auditOrg.Valid || auditOrg.Int64 != org.ID {
		t.Fatalf("audit scopes: org=%v office=%v", auditOrg, auditOffice)
	}
}

// A user with memberships in several pre-008 offices gets exactly one organization
// membership; the earliest admin of the installation becomes the owner (blocker: the first
// draft of migration 008 crashed on the PRIMARY KEY for exactly this case).
func TestTenancyMigrationDedupesMultiOfficeUsers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db := pre008DB(t, path)
	now := time.Now().Unix()
	stmts := []struct {
		q    string
		args []any
	}{
		{`INSERT INTO schema_migrations(version, applied_at) VALUES (1,?),(2,?),(3,?),(4,?),(5,?),(6,?),(7,?)`, []any{now, now, now, now, now, now, now}},
		{`INSERT INTO offices(id,slug,name,map_json,created_at) VALUES (7,'default','Main','{}',?), (8,'branch','Branch','{}',?)`, []any{now, now}},
		{`INSERT INTO users(id,name,avatar_json,created_at) VALUES (11,'Ana','{}',?), (12,'Bob','{}',?)`, []any{now, now}},
		// Ana: earliest admin overall (office 7) and a member of office 8; Bob: admin of office 8
		{`INSERT INTO memberships(office_id,user_id,role,joined_at) VALUES (7,11,'admin',?), (8,11,'member',?), (8,12,'admin',?)`, []any{now, now + 1, now + 2}},
	}
	for i, st := range stmts {
		if _, err := db.Exec(st.q, st.args...); err != nil {
			db.Close()
			t.Fatalf("seed %d: %v", i, err)
		}
	}
	db.Close()

	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	org, err := s.OrganizationBySlug(ctx, "default")
	if err != nil {
		t.Fatal(err)
	}
	if role, err := s.OrgRole(ctx, org.ID, 11); err != nil || role != "owner" {
		t.Fatalf("Ana must be owner once, not a duplicate row: %q %v", role, err)
	}
	if role, err := s.OrgRole(ctx, org.ID, 12); err != nil || role != "admin" {
		t.Fatalf("Bob must be admin: %q %v", role, err)
	}
	var n int
	if err := s.DB.QueryRow(`SELECT COUNT(*) FROM organization_members`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("one membership row per user: %d %v", n, err)
	}
}

// Workspace slugs are unique per organization: two organizations may both have an
// "engineering-office" workspace, one organization may not (blocker: the old global
// offices.slug UNIQUE constraint would have prevented the first case forever).
func TestWorkspaceSlugScope(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	uid := orgUser(t, s, "A")
	orgA, _ := s.CreateOrganization(ctx, "acme", "Acme", "", "", uid)
	orgB, _ := s.CreateOrganization(ctx, "beta", "Beta", "", "", uid)
	now := time.Now().Unix()

	ins := func(orgID int64, slug, wsSlug string) error {
		_, err := s.DB.Exec(`INSERT INTO offices(slug,name,map_json,created_at,org_id,ws_slug) VALUES (?,?, '{}', ?, ?, ?)`,
			slug, "Office", now, orgID, wsSlug)
		return err
	}
	if err := ins(orgA.ID, "acme-eng", "engineering-office"); err != nil {
		t.Fatal(err)
	}
	if err := ins(orgB.ID, "beta-eng", "engineering-office"); err != nil {
		t.Fatalf("two organizations may share a workspace slug: %v", err)
	}
	if err := ins(orgA.ID, "acme-eng-2", "engineering-office"); err == nil {
		t.Fatal("the same organization may not reuse the workspace slug")
	}
}

// On a fresh database the first joiner of the default office becomes the organization owner
// and every joiner gets an organization membership (finding: EnsureOffice used to bootstrap
// an ownerless organization nobody could administer).
func TestEnsureOfficeMirrorsMembersIntoTheOrganization(t *testing.T) {
	s := newOrgStore(t) // fresh: no organization yet
	ctx := context.Background()
	if _, err := s.EnsureOffice(ctx, "default", "Office", "{}"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.EnsureOffice(ctx, "default", "Office", "{}"); err != nil {
		t.Fatal(err)
	}
	first, _, err := s.AddMember(ctx, 1, "Ana", []byte("{}"), "")
	if err != nil {
		t.Fatal(err)
	}
	if role, err := s.OrgRole(ctx, 1, first); err != nil || role != "owner" {
		t.Fatalf("the first member of a fresh install must own the organization: %q %v", role, err)
	}
	second, _, err := s.AddMember(ctx, 1, "Bob", []byte("{}"), "")
	if err != nil {
		t.Fatal(err)
	}
	if role, err := s.OrgRole(ctx, 1, second); err != nil || role != "member" {
		t.Fatalf("the second member must be an organization member: %q %v", role, err)
	}
	// a session of the owner resolves the org context
	tok, err := s.CreateAccountSession(ctx, first, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SwitchSessionOrg(ctx, tok, 1, first); err != nil {
		t.Fatal(err)
	}
	if se, err := s.LookupSession(ctx, tok); err != nil || se.OrgRole != "owner" {
		t.Fatalf("session org role: %+v %v", se, err)
	}
	// a session token of another user cannot be pointed anywhere by this user
	if err := s.SwitchSessionOrg(ctx, tok, 1, second); err != ErrNotFound {
		t.Fatalf("session ownership must be enforced: %v", err)
	}
}

// The bootstrap organization of a fresh install is legacy-operational: office joiners must
// never be pushed through the onboarding wizard (regression: fresh joiners hit the wizard).
func TestEnsureOfficeBootstrapsAnOnboardedOrganization(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	if _, err := s.EnsureOffice(ctx, "default", "Office", "{}"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.EnsureOffice(ctx, "default", "Office", "{}"); err != nil {
		t.Fatal(err)
	}
	uid := orgUser(t, s, "Mia")
	_ = uid
	first, _, err := s.AddMember(ctx, 1, "Mia", []byte("{}"), "")
	if err != nil {
		t.Fatal(err)
	}
	if org, err := s.OrganizationByID(ctx, 1); err != nil || !org.OnboardingDone {
		t.Fatalf("bootstrap org must be onboarded: %+v %v", org, err)
	}
	_ = first
}

// TestBindSessionOrgHealsOrglessSessions: the /api/me heal (plan §4.2) binds an org-less
// account session to the user's first membership and never touches the office binding.
func TestBindSessionOrgHealsOrglessSessions(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	uid := orgUser(t, s, "Healed")

	tok, err := s.CreateAccountSession(ctx, uid, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	org, err := s.CreateOrganization(ctx, "heal", "Heal Org", "", "", uid)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.BindSessionOrg(ctx, tok, org.ID); err != nil {
		t.Fatal(err)
	}
	se, err := s.LookupSession(ctx, tok)
	if err != nil {
		t.Fatal(err)
	}
	if se.OrgID == nil || *se.OrgID != org.ID {
		t.Fatalf("session org not healed: %v", se.OrgID)
	}
	if se.OrgRole != "owner" {
		t.Fatalf("healed role: %q (want owner)", se.OrgRole)
	}
	// write-once: a second heal attempt reports not-found and leaves the binding alone
	if err := s.BindSessionOrg(ctx, tok, org.ID); err != ErrNotFound {
		t.Fatalf("second heal: %v (want ErrNotFound)", err)
	}
}

// TestRemoveOrgMemberDeletesSessions: removal ends every session bound to the org or to
// its offices, so /api/me reports the client's removal contract (plan §4.10).
func TestRemoveOrgMemberDeletesSessions(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	owner := orgUser(t, s, "Owner")
	member := orgUser(t, s, "Gone")

	org, err := s.CreateOrganization(ctx, "rm", "Remove Org", "", "", owner)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.ExecContext(ctx, `INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?, 'member', ?)`, org.ID, member, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	mtok, err := s.CreateAccountSession(ctx, member, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SwitchSessionOrg(ctx, mtok, org.ID, member); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveOrgMember(ctx, org.ID, member); err != nil {
		t.Fatal(err)
	}
	if _, err := s.LookupSession(ctx, mtok); !errors.Is(err, ErrNotFound) {
		t.Fatalf("member session must be deleted on removal: %v", err)
	}
}
