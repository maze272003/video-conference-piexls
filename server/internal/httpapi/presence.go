package httpapi

import (
	"net/http"
	"sort"

	"strconv"
	"tilework/internal/world"

	"tilework/internal/store"
)

// Org presence: which members are online and in which workspace of this organization.
// Read-only aggregation of the live world registry — online-ness at workspace granularity
// only, never coordinates. Organization members only; foreign orgs 404 via orgRef.

func (s *Server) orgPresence(w http.ResponseWriter, r *http.Request) {
	org, se, role, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	// only the caller's authorized workspaces are revealed: guests get nothing, members
	// see org-wide + their team workspaces exactly as the workspace list does
	if role == "guest" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}
	list, err := s.st.WorkspacesForCaller(r.Context(), org.ID, se.UserID, role == "owner" || role == "admin")
	if err != nil {
		s.log.Error("workspaces for caller", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	index := make(map[int64]string, len(list))
	for _, wsm := range list {
		if wsm.Archived {
			continue
		}
		index[wsm.ID] = wsm.Name
	}
	type row struct {
		UserID      int64  `json:"userId"`
		Name        string `json:"name"`
		Status      string `json:"status"`
		Workspace   string `json:"workspace"`
		WorkspaceID int64  `json:"workspaceId"`
	}
	out := []row{}
	s.mu.Lock()
	worlds := make(map[int64]*world.World, len(s.worlds))
	for id, wd := range s.worlds {
		worlds[id] = wd
	}
	s.mu.Unlock()
	for officeID, wd := range worlds {
		name, isOrg := index[officeID]
		if !isOrg {
			continue
		}
		entries, err := wd.Presence(r.Context())
		if err != nil {
			continue // a world busy shutting down simply contributes nobody
		}
		for _, e := range entries {
			out = append(out, row{UserID: int64(e.ID), Name: e.Name, Status: e.Status, Workspace: name, WorkspaceID: officeID})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Workspace != out[j].Workspace {
			return out[i].Workspace < out[j].Workspace
		}
		return out[i].Name < out[j].Name
	})
	writeJSON(w, http.StatusOK, map[string]any{"online": out, "count": len(out)})
}

var _ = store.ErrNotFound
