package manager

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

var errReportLimit = errors.New("report exceeds snapshot limit")

type reportSource struct {
	client    *http.Client
	base      *url.URL
	key       string
	now       time.Time
	libraries map[string]DiscoveredLibrary
}

func newReportSource(values map[string]any, now time.Time) (reportSource, error) {
	base, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
	if err != nil {
		return reportSource{}, err
	}
	if !configValueConfigured(values["ApiKey"]) {
		return reportSource{}, errIntegrationResponse
	}
	return reportSource{client: newLANOnlyHTTPClient(), base: base, key: configMapString(values, "ApiKey"), now: now}, nil
}

// Only reuse library identity, archival and selection checks from a recent
// full scan on this local day. A restored snapshot has no such proof.
func (snap *reportSnapshot) librariesCurrent(now time.Time) bool {
	return snap != nil && !snap.lastFull.IsZero() && !now.Before(snap.lastFull) && now.Sub(snap.lastFull) < 30*time.Minute &&
		snap.lastFull.In(now.Location()).Format(time.DateOnly) == now.Format(time.DateOnly)
}

func fetchReport(ctx context.Context, values map[string]any, scope string, now time.Time, prior *reportSnapshot, auto bool) (*reportSnapshot, error) {
	source, err := newReportSource(values, now)
	if err != nil {
		return nil, err
	}
	defer source.client.CloseIdleConnections()
	snap := &reportSnapshot{ConfigRevision: scope, UpdatedAt: now.UTC()}
	recent := auto && prior.librariesCurrent(now)
	if recent {
		snap.lastFull, source.libraries = prior.lastFull, prior.Libraries
	} else {
		included, valid := includedPickLibraries(values)
		if !valid {
			return nil, errIntegrationResponse
		}
		libs, err := discoverScopedLibraries(ctx, source.client, source.base, source.key, "", len(included) == 0)
		if err != nil {
			return nil, err
		}
		source.libraries = make(map[string]DiscoveredLibrary)
		for _, lib := range libs {
			if validPickID(lib.ID) && lib.Availability == "active" && (len(included) == 0 || included[lib.ID]) {
				lib.Name = reportText(lib.Name, 100, "Library "+lib.ID)
				lib.ItemCount = ""
				source.libraries[lib.ID] = lib
			}
		}
		if len(source.libraries) == 0 {
			return nil, errIntegrationResponse
		}
		snap.lastFull = now
	}
	snap.Libraries = source.libraries
	first := reportFirstDay(now)
	if recent {
		first = now.AddDate(0, 0, -1).Format(time.DateOnly)
	}
	rows, err := source.history(ctx, first)
	if err != nil {
		return nil, err
	}
	// Current streams are optional and never enter the historical totals.
	snap.Sessions = source.sessions(ctx)
	if recent {
		// Subsequent live polls only need new sessions when the recent window
		// has not changed. This also avoids refetching an unchanged resume
		// straddling the overlap on every poll.
		digest := sha256.New()
		_ = json.NewEncoder(digest).Encode(rows)
		copy(snap.recentDigest[:], digest.Sum(nil))
		if snap.recentDigest == prior.recentDigest {
			snap.Rows, snap.Version = prior.Rows, prior.Version
			return snap, nil
		}
		for _, row := range prior.Rows {
			if row.Day >= first {
				continue
			}
			if _, resumed := rows[row.ID]; resumed {
				// A resumed play crosses the overlap. Resolve the whole group
				// before publication instead of adding already-counted seconds.
				rows, err = source.history(ctx, reportFirstDay(now))
				if err != nil {
					return nil, err
				}
				break
			}
			rows[row.ID] = row
		}
	}
	if len(rows) > maxReportRows {
		return nil, errReportLimit
	}
	snap.Rows = make([]reportRow, 0, len(rows))
	for _, row := range rows {
		snap.Rows = append(snap.Rows, row)
	}
	slices.SortFunc(snap.Rows, func(a, b reportRow) int {
		return cmp.Or(cmp.Compare(b.Day, a.Day), cmp.Compare(b.Hour, a.Hour), cmp.Compare(b.Minute, a.Minute), cmp.Compare(a.ID, b.ID))
	})
	return snap, nil
}

// Read fragments before grouping so the exact Manager calendar window can
// be applied even if Tautulli is in a different timezone. Query a small margin
// around both midnight boundaries. The extra rows never enter the snapshot.
func (src reportSource) history(ctx context.Context, first string) (map[string]reportRow, error) {
	const pageSize = 250
	begin, err := time.Parse(time.DateOnly, first)
	if err != nil {
		return nil, err
	}
	today := src.now.Format(time.DateOnly)
	rows := make(map[string]reportRow)
	count := 0
	for _, lib := range src.libraries {
		q := url.Values{
			"after":      {begin.AddDate(0, 0, -2).Format(time.DateOnly)},
			"before":     {src.now.AddDate(0, 0, 3).Format(time.DateOnly)},
			"section_id": {lib.ID}, "include_archived": {"0"}, "include_activity": {"0"}, "grouping": {"0"},
			"order_column": {"started"}, "order_dir": {"desc"}, "length": {strconv.Itoa(pageSize)},
		}
		seen := make(map[string]bool)
		for start, total := 0, -1; total < 0 || start < total; {
			q.Set("start", strconv.Itoa(start))
			var page struct {
				Count json.Number      `json:"recordsFiltered"`
				Data  []map[string]any `json:"data"`
			}
			if err := tautulliCommandWithParams(ctx, src.client, src.base, src.key, "get_history", q, &page); err != nil {
				return nil, err
			}
			n, err := page.Count.Int64()
			if err != nil || n < 0 || page.Data == nil || len(page.Data) > pageSize || int64(start+len(page.Data)) > n ||
				len(page.Data) == 0 && int64(start) < n || total >= 0 && n != int64(total) {
				return nil, errIntegrationResponse
			}
			// Cap fragments as well as grouped rows. A moving or repeating
			// page must leave the prior complete report untouched.
			if n > maxReportRows*4 || count+len(page.Data) > maxReportRows*4 {
				return nil, errReportLimit
			}
			total = int(n)
			for _, item := range page.Data {
				id := discoveryID(item["row_id"])
				if id == "" {
					id = discoveryID(item["id"])
				}
				if !validPickID(id) || seen[id] {
					return nil, errIntegrationResponse
				}
				seen[id] = true
				row, ok := src.row(item, lib, false)
				if !ok {
					continue
				}
				if row.Day == "" || row.Duration < 0 || row.Duration > (reportDays+1)*86400 {
					return nil, errIntegrationResponse
				}
				if row.Day < first || row.Day > today {
					continue
				}
				ref := discoveryID(item["reference_id"])
				if !validPickID(ref) {
					ref = id
				}
				row.ID = lib.ID + ":" + row.UserID + ":" + ref
				if later, exists := rows[row.ID]; exists {
					// The page order is newest first. Preserve the last
					// player's metadata and the earliest start of this play.
					if later.Duration+row.Duration > (reportDays+1)*86400 {
						return nil, errIntegrationResponse
					}
					later.Day, later.Hour, later.Minute, later.Started = row.Day, row.Hour, row.Minute, row.Started
					later.Duration += row.Duration
					row = later
				}
				rows[row.ID] = row
				if len(rows) > maxReportRows {
					return nil, errReportLimit
				}
			}
			count += len(page.Data)
			start += len(page.Data)
		}
	}
	return rows, nil
}

func (src reportSource) sessions(ctx context.Context) []reportRow {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var response struct {
		Sessions []map[string]any `json:"sessions"`
	}
	if tautulliCommand(ctx, src.client, src.base, src.key, "get_activity", &response) != nil || response.Sessions == nil {
		return nil
	}
	sessions := make([]reportRow, 0, len(response.Sessions))
	for _, item := range response.Sessions {
		lib, allowed := src.libraries[discoveryID(item["section_id"])]
		if !allowed || lib.Availability != "active" || item["state"] == "stopped" {
			continue
		}
		row, ok := src.row(item, lib, true)
		if !ok {
			continue
		}
		row.ID = fmt.Sprintf("active-%x", sha256.Sum256([]byte(fmt.Sprint(item["session_key"], ":", item["session_id"], ":", row.MediaID, ":", row.UserID))))
		sessions = append(sessions, row)
	}
	return sessions
}

func reportNumber(value any) int64 {
	n, err := strconv.ParseInt(fmt.Sprint(value), 10, 64)
	if err != nil || n < 0 {
		return -1
	}
	return n
}

func reportText(value any, limit int, fallback string) string {
	raw, _ := value.(string)
	text := sanitizeEvidence(raw, limit)
	lower := strings.ToLower(text)
	if text == "" || strings.Contains(text, "://") || strings.Contains(text, "@") || strings.Contains(lower, "apikey") ||
		strings.Contains(lower, "plex-token") || net.ParseIP(text) != nil {
		return fallback
	}
	return strings.ToValidUTF8(text, "")
}

// Stream labels have a small vocabulary. Never forward arbitrary provider
// text (such as a file name or device identifier) as a technical detail.
const reportResolutionPattern = `(?:[1-9][0-9]{2,3}[ip]?|[248]k|sd)`

var (
	reportResolution = regexp.MustCompile(`(?i)^` + reportResolutionPattern + `$`)
	reportQuality    = regexp.MustCompile(`(?i)^(?:original|[0-9]{1,4}(?:\.[0-9]{1,3})? [mk]bps(?: ` + reportResolutionPattern + `)?)$`)
	reportCodec      = regexp.MustCompile(`(?i)^(?:h\.?26[1-6]|avc1?|hevc|av1|vp[689]|mpeg[124](?:video)?|vc-?1|wmv[123]|mjpeg|theora|prores|xvid|divx)$`)
)

func reportStreamLabel(pattern *regexp.Regexp, values ...any) string {
	for _, value := range values {
		label := strings.TrimSpace(fmt.Sprint(value))
		if pattern.MatchString(label) {
			return label
		}
	}
	return ""
}

func (row *reportRow) setStreamDetails(item map[string]any) {
	// Media bitrate and the required session bandwidth are different metrics.
	if kbps, err := strconv.ParseUint(sanitizeNumericEvidence(item["bandwidth"]), 10, 32); err == nil {
		row.Bandwidth = uint32(kbps)
	}
	row.QualityProfile = reportStreamLabel(reportQuality, item["quality_profile"])
	if row.Stream == "Transcode" {
		row.Throttled, _ = libraryFlag(item["transcode_throttled"])
	}
	if row.Type == "track" {
		return
	}
	row.VideoCodec = reportStreamLabel(reportCodec, item["stream_video_codec"])
	row.VideoResolution = reportStreamLabel(reportResolution, item["stream_video_full_resolution"], item["stream_video_resolution"])
	if row.VideoResolution == "" && row.Stream == "Direct Play" {
		row.VideoResolution = reportStreamLabel(reportResolution, item["video_full_resolution"], item["video_resolution"])
	}
}

func (src reportSource) row(item map[string]any, lib DiscoveredLibrary, active bool) (reportRow, bool) {
	for _, key := range []string{"user_is_archived", "library_is_archived", "deleted_section", "deleted_user"} {
		if v, present := item[key]; present {
			if key == "user_is_archived" && v == nil && discoveryUserID(item["user_id"]) == "" {
				continue // Unmatched local playback has no joined user record.
			}
			if set, ok := libraryFlag(v); set || !ok {
				return reportRow{}, false
			}
		}
	}
	if section, present := item["section_id"]; present && discoveryID(section) != lib.ID {
		return reportRow{}, false
	}
	kind, _ := item["media_type"].(string)
	if !(lib.MediaType == "movie" && kind == "movie" || lib.MediaType == "show" && kind == "episode" || lib.MediaType == "artist" && kind == "track") {
		return reportRow{}, false
	}
	row := reportRow{Type: kind, Library: lib.Name, UserID: discoveryUserID(item["user_id"]),
		Player: reportText(item["player"], 100, "Unknown"), Platform: reportText(item["platform"], 80, "Unknown"),
		Stream: "Unknown", Title: reportText(item["title"], 240, "Untitled")}
	if row.UserID == "" {
		row.UserID, row.User = "0", "Unknown user"
	} else {
		row.User = reportText(item["friendly_name"], 100, reportText(item["user"], 100, "User "+row.UserID))
	}
	key := discoveryID(item["rating_key"])
	row.MediaTitle = row.Title
	if kind == "episode" {
		episodeKey := key
		key = discoveryID(item["grandparent_rating_key"])
		row.MediaTitle = reportText(item["grandparent_title"], 240, row.Title)
		season, episode := reportNumber(item["parent_media_index"]), reportNumber(item["media_index"])
		if !active {
			row.EpisodeTitle = row.Title
			if validPickID(key) && validPickID(episodeKey) && key != episodeKey {
				row.EpisodeID = lib.ID + ":" + episodeKey
			}
			// Season zero (specials) is distinct from missing metadata.
			if season >= 0 {
				row.Season = &season
			}
			if episode >= 0 {
				row.Episode = &episode
			}
		}
		if season >= 0 && episode >= 0 {
			row.Title = fmt.Sprintf("%s · S%02dE%02d · %s", row.MediaTitle, season, episode, row.Title)
		} else {
			row.Title = reportText(item["full_title"], 360, row.MediaTitle+" · "+row.Title)
		}
	} else if kind == "track" {
		row.Title = reportText(item["full_title"], 360, row.Title)
		row.MediaTitle = row.Title
	}
	if validPickID(key) {
		row.MediaID = lib.ID + ":" + key
		if !active && kind == "movie" && row.Title != "Untitled" {
			guid, _ := item["guid"].(string)
			row.movieProof = reportMovieProof(guid)
		}
	} else {
		row.MediaID = fmt.Sprintf("%s:missing-%x", lib.ID, sha256.Sum256([]byte(row.MediaTitle)))
	}
	switch item["transcode_decision"] {
	case "direct play":
		row.Stream = "Direct Play"
	case "copy", "direct stream":
		row.Stream = "Direct Stream"
	case "transcode":
		row.Stream = "Transcode"
	}
	if start := reportNumber(item["started"]); start > 0 && start <= src.now.Unix() {
		t := time.Unix(start, 0).In(src.now.Location())
		row.Day, row.Hour, row.Minute = t.Format(time.DateOnly), t.Hour(), t.Minute()
		if !active {
			row.Started = start
		}
	}
	if active {
		row.setStreamDetails(item)
		row.Duration = int(max(0, reportNumber(item["duration"])) / 1000)
		row.Progress = int(max(0, reportNumber(item["view_offset"])) / 1000)
		switch item["state"] {
		case "playing", "buffering", "paused":
			row.State = item["state"].(string)
		default:
			row.State = "unknown"
		}
	} else {
		// Only Tautulli's reported progress describes the playback position.
		// Watch time may include repeats and is not the media runtime.
		if raw, ok := item["percent_complete"]; ok {
			if pct, err := strconv.ParseFloat(strings.TrimSpace(fmt.Sprint(raw)), 64); err == nil && pct >= 0 && pct <= 100 {
				row.PercentComplete = &pct
			}
		}
		duration := reportNumber(item["play_duration"])
		if duration > (reportDays+1)*86400 {
			duration = -1
		}
		row.Duration = int(duration)
	}
	return row, true
}
