package manager

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	reportDays     = 60
	maxReportRows  = 25000
	maxReportBytes = 12 << 20
)

// Only the fields used by Reports may cross the API or storage boundary.
// A session is transient. Its duration is media length, not watched time.
type reportRow struct {
	ID              string   `json:"id"`
	Day             string   `json:"day"`
	Hour            int      `json:"hour"`
	Minute          int      `json:"minute"`
	Started         int64    `json:"started,omitempty"` // Unix seconds, absent for live sessions and pre-0.32.1 snapshots.
	Duration        int      `json:"duration"`
	UserID          string   `json:"userId"`
	User            string   `json:"user"`
	Library         string   `json:"library"`
	Type            string   `json:"type"`
	Title           string   `json:"title"`
	MediaID         string   `json:"mediaId"`
	MediaTitle      string   `json:"mediaTitle"`
	EpisodeID       string   `json:"episodeId,omitempty"`
	EpisodeTitle    string   `json:"episodeTitle,omitempty"`
	Season          *int64   `json:"season,omitempty"`
	Episode         *int64   `json:"episode,omitempty"`
	PercentComplete *float64 `json:"percentComplete,omitempty"` // Recorded progress, including an explicit zero.
	Player          string   `json:"player"`
	Platform        string   `json:"platform"`
	Stream          string   `json:"stream"`
	Progress        int      `json:"progress,omitempty"`
	State           string   `json:"state,omitempty"`
	Bandwidth       uint32   `json:"bandwidth,omitempty"` // Live session requirement in kbps.
	QualityProfile  string   `json:"qualityProfile,omitempty"`
	VideoResolution string   `json:"videoResolution,omitempty"`
	VideoCodec      string   `json:"videoCodec,omitempty"`
	Throttled       bool     `json:"throttled,omitempty"`
	movieProof      string   // In-memory digest only. Never persisted or sent to a browser.
}

type reportSnapshot struct {
	ConfigRevision string                       `json:"scope"`
	Version        string                       `json:"version"`
	UpdatedAt      time.Time                    `json:"updatedAt"`
	Libraries      map[string]DiscoveredLibrary `json:"libraries"`
	Rows           []reportRow                  `json:"plays"`
	Sessions       []reportRow                  `json:"-"`
	liveAt         time.Time
	lastFull       time.Time
	recentDigest   [sha256.Size]byte
}

type reportStore struct {
	// Serialize network refresh and clear without holding the read lock over I/O.
	refresh  sync.Mutex
	activity sync.Mutex // A slow session poll must not block clear or refresh.
	mu       sync.Mutex
	current  *reportSnapshot // immutable after publication
	path     string
	now      func() time.Time
	expiry   *time.Timer
}

func reportFirstDay(now time.Time) string {
	return now.AddDate(0, 0, 1-reportDays).Format(time.DateOnly)
}

func (snap *reportSnapshot) liveExpiry() time.Time {
	if snap.liveAt.After(snap.UpdatedAt) {
		return snap.liveAt.Add(90 * time.Second)
	}
	return snap.UpdatedAt.Add(90 * time.Second)
}

func (snapshot *reportSnapshot) version() string {
	hash := sha256.New()
	enc := json.NewEncoder(hash)
	_ = enc.Encode(snapshot.ConfigRevision)
	_ = enc.Encode(snapshot.Libraries)
	_ = enc.Encode(snapshot.Rows)
	return hex.EncodeToString(hash.Sum(nil))
}

// Loading and midnight expiry are strictly local. A corrupt, over-limit or
// obsolete file must never become a source of report rows.
func (store *reportStore) init(options Options) {
	store.path = filepath.Join(options.DataDir, "server-reports.json")
	store.now = options.Now
	info, err := os.Lstat(store.path)
	if err != nil || !info.Mode().IsRegular() {
		return
	}
	if info.Size() > maxReportBytes {
		_ = os.Remove(store.path)
		return
	}
	data, err := os.ReadFile(store.path)
	if err != nil {
		return
	}
	_, raw, exists, state := readConfigDocument(options.RuntimeRoot)
	var snap reportSnapshot
	if len(data) > maxReportBytes || state != "ready" || !exists || json.Unmarshal(data, &snap) != nil ||
		snap.ConfigRevision != configRevision(raw, true) || snap.Rows == nil || len(snap.Rows) > maxReportRows ||
		len(snap.Libraries) == 0 || snap.Version != snap.version() {
		_ = os.Remove(store.path)
		return
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	store.current = &snap
	store.pruneLocked()
	store.scheduleLocked()
}

func (store *reportStore) scheduleLocked() {
	if store.expiry != nil {
		store.expiry.Stop()
		store.expiry = nil
	}
	if store.current == nil {
		return
	}
	now := store.now()
	next := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location())
	if liveExpiry := store.current.liveExpiry(); len(store.current.Sessions) > 0 && liveExpiry.Before(next) {
		next = liveExpiry
	}
	store.expiry = time.AfterFunc(next.Sub(now), func() {
		store.mu.Lock()
		defer store.mu.Unlock()
		store.pruneLocked()
		store.scheduleLocked()
	})
}

func (store *reportStore) clearLocked() error {
	store.current = nil
	store.scheduleLocked()
	err := os.Remove(store.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (store *reportStore) save(snap *reportSnapshot) error {
	store.mu.Lock()
	defer store.mu.Unlock()
	return store.saveLocked(snap)
}

func (store *reportStore) saveLocked(snap *reportSnapshot) error {
	if len(snap.Rows) > maxReportRows {
		return errReportLimit
	}
	if snap.Version == "" {
		snap.Version = snap.version()
	}
	if store.current == nil || store.current.Version != snap.Version || !store.current.lastFull.Equal(snap.lastFull) {
		data, err := json.Marshal(snap)
		if err != nil {
			return err
		}
		if len(data) > maxReportBytes {
			return errReportLimit
		}
		if err := writePrivateBytes(store.path, data); err != nil {
			return err
		}
	}
	store.current = snap
	store.scheduleLocked()
	return nil
}

func (store *reportStore) pruneLocked() {
	snap := store.current
	if snap == nil {
		return
	}
	now := store.now()
	first := reportFirstDay(now)
	if snap.UpdatedAt.In(now.Location()).Format(time.DateOnly) < first || snap.UpdatedAt.After(now.Add(time.Minute)) {
		_ = store.clearLocked()
		return
	}
	// Rows are sorted newest first. Release older titles and all references
	// to their storage even if there is no visible Reports tab.
	end := len(snap.Rows)
	for end > 0 && snap.Rows[end-1].Day < first {
		end--
	}
	if end != len(snap.Rows) {
		trimmed := *snap
		trimmed.Rows = append([]reportRow{}, snap.Rows[:end]...)
		trimmed.Sessions = nil
		trimmed.Version = ""
		if store.saveLocked(&trimmed) != nil {
			_ = store.clearLocked()
		}
	} else if len(snap.Sessions) > 0 && !now.Before(snap.liveExpiry()) {
		trimmed := *snap
		trimmed.Sessions = nil
		store.current = &trimmed
	}
}

func (store *reportStore) load(scope string) *reportSnapshot {
	store.mu.Lock()
	defer store.mu.Unlock()
	if store.current != nil && store.current.ConfigRevision != scope {
		_ = store.clearLocked()
	}
	store.pruneLocked()
	return store.current
}

func (s *Server) reportConfig() (map[string]any, string) {
	values, raw, exists, state := readConfigDocument(s.options.RuntimeRoot)
	if !exists || state != "ready" {
		return nil, ""
	}
	return values, configRevision(raw, true)
}

func (s *Server) reportArtSnapshot() (*reportSnapshot, map[string]any) {
	values, scope := s.reportConfig()
	snap := s.reports.load(scope)
	if snap == nil {
		return nil, nil
	}
	return snap, values
}

type reportRequest struct {
	Auto    bool   `json:"auto"`
	Version string `json:"version"`
	Scope   string `json:"scope"`
}

func addReportSessions(result map[string]any, sessions []reportRow) {
	result["liveAvailable"] = sessions != nil
	if sessions == nil {
		sessions = []reportRow{}
	}
	result["sessions"] = sessions
}

func (s *Server) writeReport(w http.ResponseWriter, scope string, snap *reportSnapshot, version string, live bool) {
	result := map[string]any{
		"scope": scope, "version": "", "updatedAt": "", "today": s.options.Now().Format(time.DateOnly),
		"plays": []reportRow{}, "unchanged": false,
	}
	if snap != nil {
		result["version"], result["updatedAt"] = snap.Version, snap.UpdatedAt.In(s.options.Now().Location())
		if snap.Version == version {
			result["unchanged"] = true
			delete(result, "plays")
		} else {
			result["plays"] = snap.Rows
		}
		if live {
			addReportSessions(result, snap.Sessions)
		}
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleReports(w http.ResponseWriter, r *http.Request) {
	_, scope := s.reportConfig()
	s.writeReport(w, scope, s.reports.load(scope), "", false)
}

func writeReportConflict(w http.ResponseWriter) {
	writeAPIError(w, http.StatusConflict, "reports-changed", "Reports or the saved configuration changed. Reload reports.")
}

// Poll only the active sessions. A regular refresh owns history, library
// discovery and disk writes. Never make it wait on this network request.
func (s *Server) handleReportActivity(w http.ResponseWriter, r *http.Request) {
	var request reportRequest
	if decodeJSON(r, &request) != nil || len(request.Version) > 64 || len(request.Scope) > 64 {
		writeAPIError(w, http.StatusBadRequest, "invalid-request", "Invalid activity request.")
		return
	}
	store := &s.reports
	if !store.activity.TryLock() {
		writeAPIError(w, http.StatusConflict, "reports-busy", "A playback check is already running.")
		return
	}
	defer store.activity.Unlock()
	values, scope := s.reportConfig()
	store.mu.Lock()
	snap := store.current
	store.mu.Unlock()
	if scope == "" || request.Scope != scope || snap == nil || snap.ConfigRevision != scope || request.Version != snap.Version {
		writeReportConflict(w)
		return
	}
	now := s.options.Now()
	if !snap.librariesCurrent(now) {
		writeAPIError(w, http.StatusConflict, "reports-busy", "Wait for the next report refresh to verify libraries.")
		return
	}
	source, err := newReportSource(values, now)
	if err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, "reports-not-ready", "Check the saved Tautulli settings before refreshing reports.")
		return
	}
	defer source.client.CloseIdleConnections()
	source.libraries = snap.Libraries
	sessions := source.sessions(r.Context())
	if r.Context().Err() != nil {
		return
	}
	cookie, _ := r.Cookie(sessionCookieName) // Already required by protected.
	if _, ok := s.auth.authenticate(cookie.Value); !ok {
		writeAPIError(w, http.StatusUnauthorized, "session-expired", "Session is missing or expired.")
		return
	}
	if !s.pickRevisionCurrent(scope) {
		writeReportConflict(w)
		return
	}
	// Sessions authorize transient avatar and poster lookups. Replace them
	// only on the exact generation we read, even after a clear and reimport
	// with identical history. Preserve the history timestamp and version.
	store.mu.Lock()
	current := store.current
	valid := current == snap && snap.librariesCurrent(store.now())
	if valid {
		updated := *snap
		updated.Sessions, updated.liveAt = sessions, now
		store.current = &updated
		store.scheduleLocked()
	}
	store.mu.Unlock()
	if !valid {
		if current == nil || current.ConfigRevision != scope || current.Version != snap.Version {
			writeReportConflict(w)
		} else {
			writeAPIError(w, http.StatusConflict, "reports-busy", "A report refresh superseded the playback check.")
		}
		return
	}
	result := map[string]any{"scope": scope, "version": snap.Version}
	addReportSessions(result, sessions)
	writeJSON(w, http.StatusOK, result)
}

// Discard a superseded generation at save time, even if no one reopens
// Reports before restoring an earlier configuration.
func (s *Server) invalidateReports() error {
	s.reports.mu.Lock()
	defer s.reports.mu.Unlock()
	s.reportArt.clear()
	return s.reports.clearLocked()
}

func (s *Server) handleReportClear(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Scope string `json:"scope"`
	}
	if decodeJSON(r, &request) != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid-request", "Invalid clear request.")
		return
	}
	if !s.reports.refresh.TryLock() {
		writeAPIError(w, http.StatusConflict, "reports-busy", "Wait for the report refresh to finish.")
		return
	}
	defer s.reports.refresh.Unlock()
	_, scope := s.reportConfig()
	if request.Scope != "" && scope != request.Scope {
		writeReportConflict(w)
		return
	}
	if err := s.invalidateReports(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "reports-storage", "Could not remove the saved report.")
		return
	}
	s.writeReport(w, scope, nil, "", false)
}

func (s *Server) handleReportRefresh(w http.ResponseWriter, r *http.Request) {
	var request reportRequest
	if decodeJSON(r, &request) != nil || len(request.Version) > 64 || len(request.Scope) > 64 {
		writeAPIError(w, http.StatusBadRequest, "invalid-request", "Invalid refresh request.")
		return
	}
	if !s.reports.refresh.TryLock() {
		writeAPIError(w, http.StatusConflict, "reports-busy", "A report refresh is already running.")
		return
	}
	defer s.reports.refresh.Unlock()
	values, scope := s.reportConfig()
	prior := s.reports.load(scope)
	if request.Scope != "" && scope != request.Scope || request.Auto && (prior == nil || prior.Version != request.Version) {
		writeReportConflict(w)
		return
	}
	if scope == "" || !configValueConfigured(values["ApiKey"]) || len(existingConfigIssues(values)) > 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, "reports-not-ready", "Check the saved Tautulli settings before refreshing reports.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 24*time.Second)
	defer cancel()
	now := s.options.Now()
	snap, err := fetchReport(ctx, values, scope, now, prior, request.Auto)
	cookie, _ := r.Cookie(sessionCookieName) // Already required by protected.
	if _, ok := s.auth.authenticate(cookie.Value); !ok {
		writeAPIError(w, http.StatusUnauthorized, "session-expired", "Session is missing or expired.")
		return
	}
	if !s.pickRevisionCurrent(scope) {
		writeReportConflict(w)
		return
	}
	switch {
	case errors.Is(err, errReportLimit):
		writeAPIError(w, http.StatusUnprocessableEntity, "reports-limit", "The report exceeds the local snapshot limit. Select fewer libraries and refresh.")
	case err != nil || ctx.Err() != nil:
		writeAPIError(w, http.StatusBadGateway, "reports-unavailable", "Could not refresh report history. Check Tautulli and the selected libraries.")
	default:
		if err = s.publishReport(snap, now); errors.Is(err, ErrConfigConflict) {
			writeReportConflict(w)
		} else if errors.Is(err, errReportLimit) {
			writeAPIError(w, http.StatusUnprocessableEntity, "reports-limit", "Report data exceeds the local storage limit. Select fewer libraries and refresh.")
		} else if err != nil {
			writeAPIError(w, http.StatusInternalServerError, "reports-storage", "Could not save the local report.")
		} else {
			s.writeReport(w, scope, snap, request.Version, true)
		}
	}
}

func (s *Server) publishReport(snap *reportSnapshot, started time.Time) error {
	if !s.configMu.TryLock() {
		return ErrConfigConflict
	}
	defer s.configMu.Unlock()
	if !s.pickRevisionCurrent(snap.ConfigRevision) || started.Format(time.DateOnly) != s.options.Now().Format(time.DateOnly) {
		return ErrConfigConflict
	}
	return s.reports.save(snap)
}
