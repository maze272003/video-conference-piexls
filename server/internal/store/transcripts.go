package store

import (
	"context"
)

// SaveTranscript persists one final speech-to-text line (roadmap §2.2). Transcript
// text is content: stored here, never logged (invariant 9).
func (s *Store) SaveTranscript(ctx context.Context, orgID, officeID int64, areaID string, userID int64, text string, ts int64) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO transcripts(org_id,office_id,area_id,user_id,text,ts) VALUES (?,?,?,?,?,?)`, orgID, officeID, areaID, userID, text, ts)
	return err
}

// TranscriptLine is one backfill row for the meeting Transcript tab.
type TranscriptLine struct {
	UserID int64  `json:"u"`
	Name   string `json:"n"`
	Text   string `json:"x"`
	Ts     int64  `json:"ts"`
}

// RoomTranscripts returns the room's latest transcript lines, oldest first (the tab
// renders chronologically). Access is the room's View permission (route-gated).
func (s *Store) RoomTranscripts(ctx context.Context, officeID int64, areaID string, limit int) ([]TranscriptLine, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT t.user_id, u.name, t.text, t.ts FROM transcripts t JOIN users u ON u.id = t.user_id WHERE t.office_id=? AND t.area_id=? ORDER BY t.ts DESC LIMIT ?`, officeID, areaID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TranscriptLine{}
	for rows.Next() {
		var l TranscriptLine
		if err := rows.Scan(&l.UserID, &l.Name, &l.Text, &l.Ts); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	// reverse to chronological
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, rows.Err()
}

// PurgeTranscripts deletes lines older than the cutoff (janitor).
func (s *Store) PurgeTranscripts(ctx context.Context, before int64) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM transcripts WHERE ts < ?`, before)
	return err
}
