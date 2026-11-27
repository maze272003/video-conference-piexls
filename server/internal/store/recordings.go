package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// OfficeOrg returns the organization id of one office (workspace).
func (s *Store) OfficeOrg(ctx context.Context, officeID int64) (int64, error) {
	var orgID int64
	err := s.DB.QueryRowContext(ctx, `SELECT org_id FROM offices WHERE id=?`, officeID).Scan(&orgID)
	return orgID, err
}

// Recording rows are metadata only: never a transcript of what was said.
type Recording struct {
	ID        int64
	OrgID     int64
	OfficeID  int64
	AreaID    string
	SFURoom   string
	EgressID  string
	StartedBy int64
	StartedAt int64
	EndedAt   int64
	FilePath  string
	SizeBytes int64
	Status    string // running | completed | failed | ended | deleted
	Error     string
}

const (
	RecRunning   = "running"
	RecCompleted = "completed"
	RecFailed    = "failed"
	RecEnded     = "ended"
)

// UserNameByID resolves a display name for seeding recording state ("" when unknown).
func (s *Store) UserNameByID(ctx context.Context, id int64) string {
	var name string
	_ = s.DB.QueryRowContext(ctx, `SELECT name FROM users WHERE id=?`, id).Scan(&name)
	return name
}

// ErrRecRunning reports the one-running-per-area guard (a concurrent start won).
var ErrRecRunning = errors.New("a recording is already running in this room")

// CreateRecording inserts a running row and returns its id. The partial unique index
// recordings_one_running decides races; its violation maps to ErrRecRunning.
func (s *Store) CreateRecording(ctx context.Context, orgID, officeID int64, areaID, sfuRoom, egressID string, startedBy, startedAt int64) (int64, error) {
	res, err := s.DB.ExecContext(ctx,
		`INSERT INTO recordings(org_id,office_id,area_id,sfu_room,egress_id,started_by,started_at,status) VALUES(?,?,?,?,?,?,?,'running')`,
		orgID, officeID, areaID, sfuRoom, egressID, startedBy, startedAt)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE constraint failed: recordings.office_id, recordings.area_id") {
			return 0, ErrRecRunning
		}
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) RecordingByID(ctx context.Context, id int64) (*Recording, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT id,org_id,office_id,area_id,sfu_room,egress_id,started_by,started_at,ended_at,file_path,size_bytes,status,error
FROM recordings WHERE id=?`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		return nil, ErrNotFound
	}
	var r Recording
	if err := rows.Scan(&r.ID, &r.OrgID, &r.OfficeID, &r.AreaID, &r.SFURoom, &r.EgressID, &r.StartedBy, &r.StartedAt, &r.EndedAt, &r.FilePath, &r.SizeBytes, &r.Status, &r.Error); err != nil {
		return nil, err
	}
	return &r, rows.Err()
}

func scanRecordings(rows *sql.Rows) ([]Recording, error) {
	var out []Recording
	for rows.Next() {
		var r Recording
		if err := rows.Scan(&r.ID, &r.OrgID, &r.OfficeID, &r.AreaID, &r.SFURoom, &r.EgressID, &r.StartedBy, &r.StartedAt, &r.EndedAt, &r.FilePath, &r.SizeBytes, &r.Status, &r.Error); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

const recordingCols = `SELECT id,org_id,office_id,area_id,sfu_room,egress_id,started_by,started_at,ended_at,file_path,size_bytes,status,error FROM recordings`

// RecordingsForRoom lists one room's recordings, newest first.
func (s *Store) RecordingsForRoom(ctx context.Context, officeID int64, areaID string, limit int) ([]Recording, error) {
	rows, err := s.DB.QueryContext(ctx, recordingCols+` WHERE office_id=? AND area_id=? ORDER BY id DESC LIMIT ?`, officeID, areaID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanRecordings(rows)
}

// RecordingsForOrg lists an organization's recordings, newest first.
func (s *Store) RecordingsForOrg(ctx context.Context, orgID int64, limit int) ([]Recording, error) {
	rows, err := s.DB.QueryContext(ctx, recordingCols+` WHERE org_id=? ORDER BY id DESC LIMIT ?`, orgID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanRecordings(rows)
}

// RunningRecordings returns up to limit running rows for the egress poll.
func (s *Store) RunningRecordings(ctx context.Context, limit int) ([]Recording, error) {
	rows, err := s.DB.QueryContext(ctx, recordingCols+` WHERE status='running' ORDER BY id LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanRecordings(rows)
}

// RunningRecordingsForOffice re-seeds one world after a restart (per office: a global
// query could miss this office's rows on a busy server).
func (s *Store) RunningRecordingsForOffice(ctx context.Context, officeID int64) ([]Recording, error) {
	rows, err := s.DB.QueryContext(ctx, recordingCols+` WHERE office_id=? AND status='running' ORDER BY id`, officeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanRecordings(rows)
}

// FinishRecording finalizes a row. filePath/size/error are stored as given (empty to keep).
func (s *Store) FinishRecording(ctx context.Context, id int64, status string, endedAt int64, filePath string, sizeBytes int64, errMsg string) error {
	_, err := s.DB.ExecContext(ctx,
		`UPDATE recordings SET status=?, ended_at=?, file_path=CASE WHEN ?<>'' THEN ? ELSE file_path END, size_bytes=CASE WHEN ?>0 THEN ? ELSE size_bytes END, error=? WHERE id=? AND status='running'`,
		status, endedAt, filePath, filePath, sizeBytes, sizeBytes, errMsg, id)
	return err
}

// DeleteRecording removes a row (the caller removes the file first).
func (s *Store) DeleteRecording(ctx context.Context, id int64) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM recordings WHERE id=?`, id)
	return err
}

// ExpiredRecordings lists finalized recordings older than the cutoff, for the janitor.
func (s *Store) ExpiredRecordings(ctx context.Context, before int64, limit int) ([]Recording, error) {
	rows, err := s.DB.QueryContext(ctx, recordingCols+` WHERE status IN ('completed','failed','ended') AND started_at<? ORDER BY id LIMIT ?`, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanRecordings(rows)
}
