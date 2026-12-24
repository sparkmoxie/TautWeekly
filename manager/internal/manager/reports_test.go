package manager

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestReportsScopedSnapshotLifecycle(t *testing.T) {
	now := time.Date(2026, 12, 22, 18, 30, 0, 0, time.FixedZone("report-test", -7*3600))
	playStart := now.Add(-time.Hour + 17*time.Second)
	dayZero := now.AddDate(0, 0, 1-reportDays)
	boundary := time.Date(dayZero.Year(), dayZero.Month(), dayZero.Day(), 0, 0, 0, 0, now.Location())
	const url = "/api/v1/reports"
	const secret = "synthetic-report-key"
	var calls, full, recent atomic.Int32
	var mode atomic.Int32
	var playback atomic.Int32
	taut := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		q := r.URL.Query()
		if r.URL.Path != "/api/v2" || r.Header.Get("X-Api-Key") != secret || strings.Contains(r.URL.String(), secret) {
			t.Error("unexpected report destination or credential")
		}
		var data any
		switch q.Get("cmd") {
		case "get_libraries", "get_library_names":
			data = []any{
				map[string]any{"section_id": 1, "section_name": "Movies", "section_type": "movie", "is_active": 1},
				map[string]any{"section_id": 2, "section_name": "Excluded", "section_type": "show", "is_active": 1},
				map[string]any{"section_id": 3, "section_name": "Music", "section_type": "artist", "is_active": 1},
			}
		case "get_history":
			if q.Get("section_id") != "1" || q.Get("include_activity") != "0" || q.Get("include_archived") != "0" || q.Get("grouping") != "0" {
				t.Error("history query escaped eligible scope")
			}
			if q.Get("after") < now.AddDate(0, 0, -10).Format(time.DateOnly) {
				full.Add(1)
			} else {
				recent.Add(1)
			}
			row := func(id, ref int, start time.Time, duration int, title string) map[string]any {
				return map[string]any{
					"row_id": id, "reference_id": ref, "started": start.Unix(), "play_duration": duration,
					"media_type": "movie", "title": title, "rating_key": 922, "user_id": "9007199254740999", "friendly_name": "Viewer",
					"transcode_decision": "copy", "platform": "tvOS", "player": "Screen",
					"bandwidth": 18000, "quality_profile": "Original", "stream_video_full_resolution": "4K", "stream_video_codec": "hevc",
					"machine_id": "hidden-machine", "ip_address": "192.0.2.44", "email": "hidden@example.test", "user_thumb": "https://example.test/avatar",
				}
			}
			archived := row(5, 5, now, 5, "Excluded archived")
			archived["user_is_archived"] = 1
			wrong := row(6, 6, now, 9, "Excluded library")
			wrong["section_id"] = 2
			local := row(2, 2, boundary, 60, "Boundary")
			local["user_id"] = 0
			local["friendly_name"] = "hidden@example.test"
			newer := row(4, 3, playStart.Add(59*time.Minute), 20, "A movie")
			older := row(3, 3, playStart, 40, "A movie")
			newer["percent_complete"], older["percent_complete"] = 18, 8
			rows := []any{wrong, archived, newer, older,
				local, row(1, 1, boundary.Add(-time.Second), 90, "Expired title")}
			if mode.Load() == 1 {
				http.Error(w, "hidden-machine", http.StatusBadGateway)
				return
			}
			if mode.Load() == 2 {
				resumed := row(7, 2, now, 5, "Boundary")
				resumed["user_id"] = 0
				rows = append([]any{resumed}, rows...)
			}
			if mode.Load() == 3 {
				data = map[string]any{"data": []any{}, "recordsFiltered": 1}
				break
			}
			if mode.Load() == 4 {
				data = map[string]any{"data": rows, "recordsFiltered": maxReportRows*4 + 1}
				break
			}
			// Simulate a short non-final page to exercise recordsFiltered.
			n := len(rows)
			if q.Get("start") == "0" {
				rows = rows[:2]
			} else if q.Get("start") == "2" {
				rows = rows[2:]
			} else {
				t.Error("unexpected page offset")
			}
			data = map[string]any{"data": rows, "recordsFiltered": n}
		case "get_activity":
			if mode.Load() == 5 {
				http.Error(w, "unavailable", http.StatusBadGateway)
				return
			}
			state := []string{"playing", "paused", "buffering", "unrecognized", "stopped"}[playback.Load()]
			live := map[string]any{
				"section_id": "1", "media_type": "movie", "title": "Live movie", "session_id": "hidden-session", "rating_key": "923",
				"user_id": "9", "state": state, "started": now.Unix(), "duration": "3600000", "view_offset": "75000",
				"transcode_decision": "transcode", "transcode_throttled": 1, "bandwidth": "4680", "quality_profile": "4 Mbps 720p",
				"stream_video_full_resolution": "720p", "stream_video_resolution": "720", "stream_video_codec": "h264",
				"video_full_resolution": "4K", "video_codec": "hevc", "stream_bitrate": 4000, "bitrate": 18000,
				"transcode_key": "hidden-key", "file": "hidden-path", "ip_address": "192.0.2.44", "machine_id": "hidden-machine",
			}
			if state == "paused" {
				live["transcode_decision"], live["bandwidth"], live["quality_profile"] = "copy", 21300, "Original"
				live["stream_video_full_resolution"], live["stream_video_codec"] = "4K", "hevc"
			}
			data = map[string]any{"sessions": []any{
				live,
				map[string]any{"section_id": "2", "media_type": "episode", "title": "Excluded live", "user_id": "77"},
				map[string]any{"section_id": "1", "media_type": "movie", "user_is_archived": 1, "title": "Excluded viewer"},
			}}
		default:
			t.Errorf("unexpected command %s", q.Get("cmd"))
			http.NotFound(w, r)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"response": map[string]any{"result": "success", "data": data}})
	}))
	defer taut.Close()
	root := integrationConfigRoot(t, taut.URL, secret, "", "")
	setIntegrationConfigValues(t, root, map[string]any{"IncludedLibraryIds": []string{"1"}})
	options := Options{DataDir: t.TempDir(), TautWeeklyRoot: root, RuntimeRoot: root, Version: "test", Now: func() time.Time { return now }}
	server, err := New(options)
	if err != nil {
		t.Fatal(err)
	}
	session, err := server.auth.newSession()
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: session.Token}
	get := func() *httptest.ResponseRecorder { return requestForTest(server, http.MethodGet, url, nil, cookie) }
	post := func(path string, body any, status int) string {
		t.Helper()
		b, _ := json.Marshal(body)
		rec := mutationRequestForTest(server, http.MethodPost, url+path, b, cookie, session.CSRFToken)
		if rec.Code != status || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s returned %d: %s", path, rec.Code, rec.Body)
		}
		return rec.Body.String()
	}
	if r := requestForTest(server, http.MethodGet, url, nil, nil); r.Code != 401 {
		t.Fatal("anonymous report read")
	}
	if r := requestForTest(server, http.MethodPost, url+"/activity", strings.NewReader("{}"), nil); r.Code != 401 {
		t.Fatal("anonymous activity read")
	}
	for _, path := range []string{"/refresh", "/clear", "/activity"} {
		if r := mutationRequestForTest(server, http.MethodPost, url+path, []byte("{}"), cookie, ""); r.Code != 403 {
			t.Fatal("missing CSRF protection")
		}
	}
	if r := get(); r.Code != 200 || !strings.Contains(r.Body.String(), `"plays":[]`) || calls.Load() != 0 {
		t.Fatal("passive read contacted Tautulli or returned synthetic activity")
	}
	msg := post("/refresh", reportRequest{Scope: "stale"}, 409)
	if !strings.Contains(msg, "reports-changed") || calls.Load() != 0 {
		t.Fatal("stale scope contacted upstream")
	}
	server.reports.refresh.Lock()
	post("/refresh", reportRequest{}, 409)
	post("/clear", struct{}{}, 409)
	server.reports.refresh.Unlock()
	raw := post("/refresh", reportRequest{}, 200)
	var first struct {
		Version, Scope, Today string
		Plays, Sessions       []reportRow
		LiveAvailable         bool
	}
	if json.Unmarshal([]byte(raw), &first) != nil || first.Today != "2026-12-22" || !validConfigRevision(first.Version) || len(first.Plays) != 2 || len(first.Sessions) != 1 || !first.LiveAvailable {
		t.Fatalf("bad report: %s", raw)
	}
	movie, local, live := first.Plays[0], first.Plays[1], first.Sessions[0]
	if movie.PercentComplete == nil || *movie.PercentComplete != 18 || local.PercentComplete != nil || live.PercentComplete != nil {
		t.Fatal("grouped history must use the final fragment's percent_complete and preserve missing progress")
	}
	if movie.Started != playStart.Unix() || local.Started != boundary.Unix() || live.Started != 0 || strings.Count(raw, `"started":`) != 2 {
		t.Fatal("expected exact first-fragment Unix timestamps only for recorded plays")
	}
	if movie.Duration != 60 || movie.Hour != 17 || movie.Minute != 30 || movie.UserID != "9007199254740999" || movie.Stream != "Direct Stream" || local.UserID != "0" || local.Day != reportFirstDay(now) {
		t.Fatalf("bad grouping/date: %+v", first.Plays)
	}
	if live.Duration != 3600 || live.Progress != 75 || live.State != "playing" {
		t.Fatalf("bad live session: %+v", live)
	}
	if live.Stream != "Transcode" || !live.Throttled || live.Bandwidth != 4680 || live.QualityProfile != "4 Mbps 720p" ||
		live.VideoResolution != "720p" || live.VideoCodec != "h264" {
		t.Fatalf("missing or incorrect live stream details: %+v", live)
	}
	file, err := os.ReadFile(server.reports.path)
	passive := get().Body.String()
	if err != nil || strings.Contains(string(file), "Live movie") || strings.Contains(passive, "sessions") {
		t.Fatal("current activity persisted")
	}
	for _, key := range []string{"bandwidth", "qualityProfile", "videoResolution", "videoCodec", "throttled"} {
		field := `"` + key + `":`
		if strings.Count(raw, field) != 1 || strings.Contains(string(file)+passive, field) {
			t.Fatalf("%s must be exclusive to live sessions", key)
		}
	}
	for _, bad := range []string{secret, "hidden-", "Excluded", "Expired title", "192.0.2.44", "example.test", "https://"} {
		if strings.Contains(string(file)+raw, bad) {
			t.Fatalf("leaked %s", bad)
		}
	}
	auto := reportRequest{Auto: true, Scope: first.Scope, Version: first.Version}
	activity := reportRequest{Scope: first.Scope, Version: first.Version}
	start := calls.Load()
	for _, stale := range []reportRequest{{}, {Scope: "old", Version: first.Version}, {Scope: first.Scope, Version: "old"}} {
		if !strings.Contains(post("/activity", stale, 409), "reports-changed") {
			t.Fatal("activity ignored a stale generation")
		}
	}
	post("/activity", map[string]string{"section_id": "2"}, 400)
	if calls.Load() != start {
		t.Fatal("invalid activity request contacted Tautulli")
	}
	initialFile, err := os.Stat(server.reports.path)
	if err != nil {
		t.Fatal(err)
	}
	historyTime := now
	for index, state := range []string{"playing", "paused", "buffering", "unknown", "stopped"} {
		now = now.Add(5 * time.Second)
		playback.Store(int32(index))
		raw := post("/activity", activity, 200)
		var poll struct {
			Scope, Version string
			Sessions       []reportRow
			LiveAvailable  bool
		}
		if json.Unmarshal([]byte(raw), &poll) != nil || poll.Scope != first.Scope || poll.Version != first.Version ||
			!poll.LiveAvailable || poll.Sessions == nil || calls.Load() != start+int32(index)+1 {
			t.Fatalf("expected exactly one activity request with the original scope: %s", raw)
		}
		for _, bad := range []string{secret, "hidden-", "Excluded", "192.0.2.44", `"plays"`, `"updatedAt"`} {
			if strings.Contains(raw, bad) {
				t.Fatalf("unexpected activity field %s", bad)
			}
		}
		snap := server.reports.load(first.Scope)
		if snap == nil || !snap.UpdatedAt.Equal(historyTime) || !snap.liveExpiry().Equal(now.Add(90*time.Second)) ||
			snap.Version != first.Version || len(snap.Sessions) != len(poll.Sessions) {
			t.Fatal("activity changed saved history or failed to update transient sessions")
		}
		if state == "stopped" {
			if len(poll.Sessions) != 0 || reportAvatarAllowed(snap, "9") {
				t.Fatal("stopped session retained a live avatar grant or appeared as active")
			}
		} else if len(poll.Sessions) != 1 || poll.Sessions[0].ID != live.ID || poll.Sessions[0].State != state ||
			poll.Sessions[0].Duration != 3600 || poll.Sessions[0].Progress != 75 || !reportAvatarAllowed(snap, "9") {
			t.Fatalf("wrong session identity, state or position: %s", raw)
		} else if state == "paused" {
			paused := poll.Sessions[0]
			if paused.Stream != "Direct Stream" || paused.Throttled || paused.Bandwidth != 21300 || paused.QualityProfile != "Original" ||
				paused.VideoResolution != "4K" || paused.VideoCodec != "hevc" {
				t.Fatalf("activity poll did not update stream details: %s", raw)
			}
		}
	}
	playback.Store(0)
	mode.Store(5)
	if raw := post("/activity", activity, 200); !strings.Contains(raw, `"liveAvailable":false`) || !strings.Contains(raw, `"sessions":[]`) {
		t.Fatal("unavailable live activity reported as zero sessions")
	}
	mode.Store(0)
	if info, err := os.Stat(server.reports.path); err != nil || !os.SameFile(initialFile, info) || !initialFile.ModTime().Equal(info.ModTime()) {
		t.Fatal("activity poll rewrote the private snapshot")
	}
	now = historyTime.Add(30 * time.Second)
	raw = post("/refresh", auto, 200)
	if !strings.Contains(raw, `"unchanged":true`) || strings.Contains(raw, `"plays"`) || recent.Load() != 2 || full.Load() != 2 {
		t.Fatalf("expected small unchanged delta: %s", raw)
	}
	mode.Store(5)
	if raw = post("/refresh", auto, 200); !strings.Contains(raw, `"liveAvailable":false`) {
		t.Fatal("unavailable live state shown as an empty server")
	}
	for _, failure := range []int32{1, 3, 4} {
		mode.Store(failure)
		want := 502
		if failure == 4 {
			want = 422
		}
		post("/refresh", auto, want)
		if !strings.Contains(get().Body.String(), first.Version) {
			t.Fatal("incomplete snapshot replaced good data")
		}
	}
	mode.Store(2)
	// The new fragment belongs to a previous play overlapping the delta.
	raw = post("/refresh", auto, 200)
	if !strings.Contains(raw, `"duration":65`) || full.Load() != 4 {
		t.Fatal("cross-boundary resume did not reconcile the entire group")
	}
	before := calls.Load()
	var restored reportStore
	restored.init(options)
	if snap := restored.load(first.Scope); snap == nil || len(snap.Rows) != 2 || snap.Rows[1].Started != boundary.Unix() || snap.Sessions != nil {
		t.Fatal("restart lost the private snapshot or retained live rows")
	}
	now = now.AddDate(0, 0, 1)
	if snap := restored.load(first.Scope); snap == nil || len(snap.Rows) != 1 {
		t.Fatal("midnight did not prune the oldest calendar day")
	}
	if calls.Load() != before {
		t.Fatal("local restore or expiry contacted Tautulli")
	}
	restored.mu.Lock()
	_ = restored.clearLocked()
	restored.mu.Unlock()
	now = now.AddDate(0, 0, -1)
	mode.Store(0)
	post("/refresh", reportRequest{}, 200)
	post("/clear", map[string]string{"scope": first.Scope}, 200)
	if _, err = os.Stat(server.reports.path); !os.IsNotExist(err) {
		t.Fatal("saved snapshot remained after clear")
	}
	post("/refresh", auto, 409)
	post("/activity", activity, 409)
	post("/refresh", reportRequest{}, 200)
	changed := validConfigSaveRequest(t, ReadConfigEditor(root))
	changed.Values["IncludedLibraryIds"] = json.RawMessage(`["2"]`)
	body, _ := json.Marshal(changed)
	if rec := mutationRequestForTest(server, http.MethodPut, "/api/v1/config", body, cookie, session.CSRFToken); rec.Code != 200 {
		t.Fatalf("could not switch configuration: %s", rec.Body)
	}
	if _, err = os.Stat(server.reports.path); !os.IsNotExist(err) {
		t.Fatal("obsolete scope not dropped on save")
	}
	if strings.Contains(get().Body.String(), "A movie") {
		t.Fatal("prior config rows visible")
	}
	if err := server.publishReport(&reportSnapshot{ConfigRevision: first.Scope}, now); !errors.Is(err, ErrConfigConflict) {
		t.Fatal("pending refresh published a superseded revision")
	}
}

func TestReportStreamDetails(t *testing.T) {
	source := reportSource{now: time.Now()}
	movies := DiscoveredLibrary{ID: "1", MediaType: "movie", Name: "Movies"}
	item := map[string]any{
		"media_type": "movie", "video_full_resolution": "1080i", "video_resolution": "1080", "video_codec": "hevc",
		"transcode_throttled": "1", "stream_bitrate": 900, "bitrate": 13000,
	}
	for decision, want := range map[string]string{
		"direct play": "Direct Play", "direct stream": "Direct Stream", "copy": "Direct Stream", "transcode": "Transcode", "": "Unknown",
	} {
		item["transcode_decision"] = decision
		row, ok := source.row(item, movies, true)
		resolution := ""
		if decision == "direct play" {
			resolution = "1080i"
		}
		if !ok || row.Stream != want || row.VideoResolution != resolution || row.VideoCodec != "" || row.Throttled != (want == "Transcode") ||
			row.Bandwidth != 0 || row.QualityProfile != "" {
			t.Errorf("unexpected fallback for %q: %+v", decision, row)
		}
	}
	item["transcode_decision"] = "transcode"
	item["stream_video_resolution"], item["quality_profile"] = json.Number("480"), "1.5 Mbps 480p"
	row, _ := source.row(item, movies, true)
	if row.VideoResolution != "480" || row.QualityProfile != "1.5 Mbps 480p" {
		t.Fatalf("lost numeric stream resolution or fractional quality profile: %+v", row)
	}
	item["media_type"], item["quality_profile"], item["stream_video_codec"] = "track", "192 kbps", "h264"
	music := DiscoveredLibrary{ID: "2", MediaType: "artist", Name: "Music"}
	if row, ok := source.row(item, music, true); !ok || row.QualityProfile != "192 kbps" || row.VideoResolution != "" || row.VideoCodec != "" {
		t.Fatalf("unexpected music stream details: %+v", row)
	}
}

func TestReportStreamDetailsOmitUnsafeValues(t *testing.T) {
	source := reportSource{now: time.Now()}
	movies := DiscoveredLibrary{ID: "1", MediaType: "movie", Name: "Movies"}
	item := map[string]any{"media_type": "movie", "transcode_decision": "transcode", "stream_bitrate": 1200, "bitrate": 14000}
	plain, _ := source.row(item, movies, true)
	for _, bad := range []any{nil, false, -1, 0, "0", "+12", "12.34", "4294967296", "Unknown", "hidden-machine", "hidden@example.test",
		"192.0.2.44", "https://example.test", "X-Plex-Token=hidden", "h264\nhidden", "Original" + strings.Repeat(" ", 100) + "hidden",
		map[string]any{"label": "Original"}, []any{"720p"}} {
		for _, key := range []string{"bandwidth", "quality_profile", "stream_video_full_resolution", "stream_video_resolution", "stream_video_codec", "transcode_throttled"} {
			item[key] = bad
		}
		if row, ok := source.row(item, movies, true); !ok || row != plain {
			t.Errorf("unsafe or malformed stream value %v affected the session: %+v", bad, row)
		}
	}
}

func TestReportActivityWindow(t *testing.T) {
	now := time.Date(2026, 12, 23, 23, 59, 0, 0, time.UTC)
	prior := &reportSnapshot{lastFull: now}
	if !prior.librariesCurrent(now.Add(5*time.Second)) || prior.librariesCurrent(now.Add(time.Minute)) ||
		prior.librariesCurrent(now.Add(-time.Second)) {
		t.Fatal("scope was reused across a calendar boundary or backwards clock adjustment")
	}
	prior.lastFull = now.Add(-30 * time.Minute)
	if prior.librariesCurrent(now) {
		t.Fatal("session checks extended the library verification window")
	}
}

func TestReportActivityInFlight(t *testing.T) {
	for _, change := range []string{"clear", "refresh", "logout", "config"} {
		t.Run(change, func(t *testing.T) {
			started, release := make(chan struct{}, 1), make(chan struct{})
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) != 1 || r.URL.Query().Get("cmd") != "get_activity" {
					t.Error("unexpected concurrent request or history lookup")
					http.Error(w, "unexpected request", 500)
					return
				}
				started <- struct{}{}
				select {
				case <-r.Context().Done():
					return
				case <-release:
				}
				writeJSON(w, 200, map[string]any{"response": map[string]any{"result": "success", "data": map[string]any{
					"sessions": []any{map[string]any{"section_id": "1", "media_type": "movie", "title": "Stale session", "state": "playing"}},
				}}})
			}))
			defer upstream.Close()
			s, root, cookie, csrf, _ := setupPickAPI(t)
			setIntegrationConfigValues(t, root, map[string]any{"TautulliUrl": upstream.URL})
			snap := *seedArtReport(t, s)
			body, _ := json.Marshal(reportRequest{Scope: snap.ConfigRevision, Version: snap.Version})
			poll := func() *httptest.ResponseRecorder {
				return mutationRequestForTest(s, "POST", "/api/v1/reports/activity", body, cookie, csrf)
			}
			// A restored snapshot cannot authorize upstream calls until the
			// regular refresh verifies the current library selection again.
			if r := poll(); r.Code != 409 || !strings.Contains(r.Body.String(), "reports-busy") || calls.Load() != 0 {
				t.Fatal("unverified libraries authorized a session check")
			}
			snap.lastFull = s.options.Now()
			if err := s.reports.save(&snap); err != nil {
				t.Fatal(err)
			}
			result := make(chan *httptest.ResponseRecorder, 1)
			go func() { result <- poll() }()
			select {
			case <-started:
			case rec := <-result:
				t.Fatalf("premature response: %s", rec.Body)
			case <-time.After(4 * time.Second):
				t.Fatal("activity poll never started")
			}
			if rec := poll(); rec.Code != 409 || !strings.Contains(rec.Body.String(), "reports-busy") {
				t.Fatal("concurrent checks were not bounded")
			}
			want := 409
			switch change {
			case "clear":
				if rec := mutationRequestForTest(s, "POST", "/api/v1/reports/clear", []byte("{}"), cookie, csrf); rec.Code != 200 {
					t.Fatal("activity blocked clear")
				}
			case "refresh":
				next := snap
				next.UpdatedAt = next.UpdatedAt.Add(time.Second)
				if err := s.reports.save(&next); err != nil {
					t.Fatal(err)
				}
			case "logout":
				s.auth.logout(cookie.Value)
				want = 401
			case "config":
				setIntegrationConfigValues(t, root, map[string]any{"IncludedLibraryIds": []string{"2"}})
			}
			close(release)
			rec := <-result
			if rec.Code != want || strings.Contains(rec.Body.String(), "Stale session") {
				t.Fatalf("stale activity result: %d %s", rec.Code, rec.Body)
			}
			if current := s.reports.load(snap.ConfigRevision); current != nil && len(current.Sessions) != 0 {
				t.Fatal("stale session entered the current snapshot")
			}
		})
	}
}

func TestReportLegacyRowEncoding(t *testing.T) {
	// The saved version hashes the exact JSON row encoding. An older snapshot
	// must still verify before its first refresh supplies Unix start times.
	const legacy = `{"id":"1:1:2","day":"2026-12-22","hour":18,"minute":30,"duration":71,"userId":"1","user":"Viewer","library":"Movies","type":"movie","title":"Film","mediaId":"1:2","mediaTitle":"Film","player":"Screen","platform":"TV","stream":"Direct Play"}`
	var row reportRow
	if err := json.Unmarshal([]byte(legacy), &row); err != nil {
		t.Fatal(err)
	}
	if encoded, err := json.Marshal(row); err != nil || string(encoded) != legacy {
		t.Fatalf("legacy row no longer verifies: %s, %v", encoded, err)
	}
}

func TestReportRowsAndLimits(t *testing.T) {
	now := time.Now()
	source := reportSource{now: now}
	show := DiscoveredLibrary{ID: "4", MediaType: "show", Name: "Series"}
	item := map[string]any{"media_type": "episode", "grandparent_rating_key": "10", "grandparent_title": "Series", "title": "Premiere", "parent_media_index": 2, "media_index": 1, "started": now.Unix(), "play_duration": 71, "user_id": "3", "friendly_name": "hidden@example.test"}
	row, ok := source.row(item, show, false)
	if !ok || row.User != "User 3" || row.MediaID != "4:10" || row.MediaTitle != "Series" || !strings.Contains(row.Title, "S02E01") {
		t.Fatalf("unexpected series %+v", row)
	}
	artist := map[string]any{"section_id": "5", "section_type": "artist", "section_name": "Music", "is_active": 1}
	if len(normalizeScopedLibraries([]map[string]any{artist}, false)) != 0 || len(normalizeScopedLibraries([]map[string]any{artist}, true)) != 1 {
		t.Fatal("music leaked into newsletter discovery or missing from reports")
	}
	if _, err := fetchReport(context.Background(), map[string]any{"TautulliUrl": "https://203.0.113.7"}, "", now, nil, false); !errors.Is(err, errLANOnlyDestination) {
		t.Fatal("unsafe network destination")
	}
	store := reportStore{}
	if !errors.Is(store.save(&reportSnapshot{Rows: make([]reportRow, maxReportRows+1)}), errReportLimit) {
		t.Fatal("oversize snapshot permitted")
	}
}

func TestReportEpisodeDetailsAndProgress(t *testing.T) {
	source := reportSource{now: time.Now()}
	show := DiscoveredLibrary{ID: "2", MediaType: "show", Name: "TV", Availability: "active"}
	item := map[string]any{
		"media_type": "episode", "grandparent_rating_key": 41, "rating_key": "9007199254740993",
		"grandparent_title": "Series", "title": "Special", "parent_media_index": "0", "media_index": 3,
		"percent_complete": "0", "started": source.now.Unix(), "play_duration": 180,
	}
	row, ok := source.row(item, show, false)
	if !ok || row.MediaID != "2:41" || row.MediaTitle != "Series" || row.EpisodeID != "2:9007199254740993" ||
		row.Season == nil || *row.Season != 0 || row.Episode == nil || *row.Episode != 3 ||
		row.EpisodeTitle != "Special" || !strings.Contains(row.Title, "S00E03") {
		t.Fatalf("lost episode identity: %+v", row)
	}
	data, err := json.Marshal(row)
	if err != nil || !strings.Contains(string(data), `"percentComplete":0`) || !strings.Contains(string(data), `"season":0`) {
		t.Fatal("explicit zero omitted from API")
	}
	snap := &reportSnapshot{Rows: []reportRow{row}, Libraries: map[string]DiscoveredLibrary{"2": show}}
	series, ok := reportArtRef(snap, row.MediaID)
	episode, found := reportArtRef(snap, row.EpisodeID)
	if !ok || !found || series.kind != "show" || series.title != "Series" || episode.kind != "episode" ||
		episode.showKey != "41" || episode.title != "Special" {
		t.Fatal("episode metadata no longer scoped separately from series")
	}
	for _, id := range []string{"1:41", "2:42", "1:9007199254740993"} {
		if _, ok := reportArtRef(snap, id); ok {
			t.Fatalf("unrelated id %s authorized", id)
		}
	}
	other := row
	other.MediaID = "2:42"
	snap.Rows = append(snap.Rows, other)
	if _, ok := reportArtRef(snap, row.EpisodeID); ok {
		t.Fatal("conflicting episode parents permitted")
	}
	live, _ := source.row(item, show, true)
	if live.PercentComplete != nil || live.EpisodeID != "" || live.Season != nil {
		t.Fatal("current activity treated as history")
	}
	delete(item, "parent_media_index")
	delete(item, "media_index")
	item["rating_key"], item["title"], item["percent_complete"] = 41, "hidden@example.test", "42.5"
	missing, _ := source.row(item, show, false)
	if missing.Season != nil || missing.Episode != nil || missing.EpisodeID != "" || missing.EpisodeTitle != "Untitled" ||
		missing.PercentComplete == nil || *missing.PercentComplete != 42.5 {
		t.Fatal("invalid episode identity, unsafe title or lost progress")
	}
	for _, value := range []any{-1, "101", "NaN", "+Inf", "unknown", nil, false} {
		item["percent_complete"] = value
		if bad, _ := source.row(item, show, false); bad.PercentComplete != nil {
			t.Errorf("accepted invalid progress %v", value)
		}
	}
}
