package manager

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func seedArtReport(t *testing.T, s *Server) *reportSnapshot {
	t.Helper()
	_, rev := s.reportConfig()
	now := s.options.Now()
	snap := &reportSnapshot{ConfigRevision: rev, UpdatedAt: now.UTC(), Libraries: map[string]DiscoveredLibrary{
		"1": {ID: "1", Availability: "active", MediaType: "movie"},
		"2": {ID: "2", Availability: "active", MediaType: "show"},
	}, Rows: []reportRow{
		{MediaID: "1:" + pickTestMovieID, MediaTitle: "Synthetic Movie", Type: "movie", UserID: "42"},
		{MediaID: "2:220", MediaTitle: "Synthetic Show", Title: "Season 1, Episode 2", Type: "episode", UserID: "12", EpisodeID: "2:222", EpisodeTitle: "Pilot"},
		{MediaID: "1:140", MediaTitle: "Reused key", Type: "movie", UserID: "87"},
		{MediaID: "1:330", MediaTitle: "Wrong section", Type: "movie", UserID: "0"},
	}}
	for i := range snap.Rows {
		snap.Rows[i].Day = now.Format(time.DateOnly)
	}
	if err := s.reports.save(snap); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.reports.mu.Lock(); defer s.reports.mu.Unlock(); _ = s.reports.clearLocked() })
	return snap
}

func TestReportArtAuthenticatedBatch(t *testing.T) {
	s, root, cookie, csrf, counters := setupPickAPI(t)
	snap := seedArtReport(t, s)
	const route = "/api/v1/reports/media"
	batch := func(ids []string, version string) []byte {
		b, _ := json.Marshal(map[string]any{"ids": ids, "version": version})
		return b
	}
	movie := "1:" + pickTestMovieID
	payload := batch([]string{movie, "2:220", movie, "1:140", "1:330", "3:330", "2:../../secret"}, snap.Version)
	if got := requestForTest(s, "POST", route, strings.NewReader(string(payload)), nil); got.Code != 401 {
		t.Error("anonymous media request")
	}
	for _, test := range []struct {
		csrf string
		body []byte
		want int
	}{
		{"", payload, 403}, {csrf, batch(nil, "stale"), 404},
		{csrf, batch(make([]string, 21), snap.Version), 400},
	} {
		if got := mutationRequestForTest(s, "POST", route, test.body, cookie, test.csrf).Code; got != test.want {
			t.Errorf("media status %d want %d", got, test.want)
		}
	}
	var result struct {
		Items []reportMedia `json:"items"`
	}
	response := mutationRequestForTest(s, "POST", route, payload, cookie, csrf)
	if response.Code != 200 || response.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(response.Body.Bytes(), &result) != nil || len(result.Items) != 2 {
		t.Fatalf("metadata response %d %s", response.Code, response.Body)
	}
	for _, bad := range []string{"fictional-pick", "127.0.0.1", "plex://", "/library/metadata", "Wrong section", "Excluded Private"} {
		if strings.Contains(response.Body.String(), bad) {
			t.Errorf("metadata included %q", bad)
		}
	}
	film, tv := result.Items[0], result.Items[1]
	if film.ID != movie || film.Critic == nil || *film.Critic != 95 || film.Audience == nil || *film.Audience != 86 || film.IMDb != nil || !strings.HasPrefix(film.Poster, "/api/v1/reports/poster?") {
		t.Fatalf("movie metadata %+v", film)
	}
	if tv.ID != "2:220" || tv.IMDb == nil || *tv.IMDb != 8.5 || tv.Critic != nil || tv.Audience != nil || tv.Poster != "" {
		t.Fatalf("TV must use series IMDb metadata: %+v", tv)
	}
	count := counters.metadataRequests.Load()
	hit := mutationRequestForTest(s, "POST", route, batch([]string{movie, "2:220"}, snap.Version), cookie, csrf)
	if hit.Code != 200 || count == 0 || counters.metadataRequests.Load() != count {
		t.Fatal("cached metadata request repeated Plex lookups")
	}
	if got := requestForTest(s, "GET", film.Poster, nil, nil); got.Code != 401 {
		t.Errorf("anonymous poster returned %d", got.Code)
	}
	for range 2 {
		got := requestForTest(s, "GET", film.Poster, nil, cookie)
		if got.Code != 200 || got.Header().Get("Content-Type") != "image/gif" || got.Header().Get("Cache-Control") != "no-store" || got.Body.String() != "GIF89a" {
			t.Fatalf("bad protected poster %d %s", got.Code, got.Body)
		}
	}
	setIntegrationConfigValues(t, root, map[string]any{"IncludedLibraryIds": []string{"2"}})
	if got := requestForTest(s, "GET", film.Poster, nil, cookie); got.Code != 404 {
		t.Fatalf("old poster survived library change: %d", got.Code)
	}
}

func TestReportArtTautulliOnlyAndAvatars(t *testing.T) {
	const profile = "https://plex.tv/users/example-user/avatar"
	var rosterCalls, imageCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.URL.Path != "/api/v2" || r.Header.Get("X-Api-Key") != "fictional-key" || q.Has("apikey") {
			t.Error("unexpected Tautulli credentials")
		}
		var data any
		switch q.Get("cmd") {
		case "get_users":
			rosterCalls.Add(1)
			data = []any{
				map[string]any{"user_id": 42, "thumb": profile, "is_active": 1},
				map[string]any{"user_id": 12, "thumb": "https://example.org/avatar"},
				map[string]any{"user_id": 87, "thumb": profile, "is_archived": 1},
				map[string]any{"user_id": 50, "thumb": profile},
			}
		case "get_metadata":
			data = map[string]any{"rating_key": pickTestMovieID, "section_id": 1, "media_type": "movie", "title": "Synthetic Movie", "thumb": "/library/metadata/" + pickTestMovieID + "/thumb/24", "rating": 7.8, "rating_image": "rottentomatoes://image.rating.ripe", "audience_rating": "9.1", "audience_rating_image": "rottentomatoes://image.rating.upright"}
		case "pms_image_proxy":
			imageCalls.Add(1)
			switch q.Get("img") {
			case profile:
				if q.Get("width") != "80" || q.Get("height") != "80" {
					t.Error("unexpected avatar dimensions")
				}
			case "/library/metadata/" + pickTestMovieID + "/thumb/24":
				if q.Get("width") != "144" || q.Get("height") != "216" {
					t.Error("unexpected poster dimensions")
				}
			default:
				t.Error("unexpected remote thumb")
			}
			_, _ = w.Write([]byte("GIF89a"))
			return
		default:
			t.Errorf("unexpected Tautulli request %q", q.Get("cmd"))
			http.NotFound(w, r)
			return
		}
		writeJSON(w, 200, map[string]any{"response": map[string]any{"result": "success", "data": data}})
	}))
	defer upstream.Close()
	s, root, cookie, csrf, _ := setupPickAPI(t)
	setIntegrationConfigValues(t, root, map[string]any{"TautulliUrl": upstream.URL, "ApiKey": "fictional-key"})
	snap := seedArtReport(t, s)
	values, _ := s.reportConfig()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	ref, ok := reportArtRef(snap, "1:"+pickTestMovieID)
	if !ok {
		t.Fatal("no movie ref")
	}
	item := loadReportMedia(t.Context(), client, values, nil, ref)
	if item.media.Critic == nil || *item.media.Critic != 78 || item.media.Audience == nil || *item.media.Audience != 91 || item.thumb == nil {
		t.Fatalf("fallback ratings %+v", item)
	}
	cache := s.reportArt.current(snap.ConfigRevision)
	if pickImageType(cache.image(t.Context(), client, values, item.thumb, false)) != "image/gif" {
		t.Error("missing Tautulli-only poster")
	}
	avatar := "/api/v1/reports/avatar?version=" + snap.Version + "&id="
	if got := requestForTest(s, "GET", avatar+"42", nil, nil); got.Code != 401 {
		t.Fatal("anonymous avatar request")
	}
	for _, id := range []string{"0", "12", "87", "50", "../42"} {
		if got := requestForTest(s, "GET", avatar+id, nil, cookie); got.Code != 404 {
			t.Errorf("unsafe avatar %s: %d", id, got.Code)
		}
	}
	var group sync.WaitGroup
	for range 10 {
		group.Go(func() {
			got := requestForTest(s, "GET", avatar+"42", nil, cookie)
			if got.Code != 200 || got.Header().Get("Content-Type") != "image/gif" || got.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("profile image status %d", got.Code)
			}
		})
	}
	group.Wait()
	if rosterCalls.Load() != 1 || imageCalls.Load() != 2 {
		t.Errorf("duplicate roster/image requests %d/%d", rosterCalls.Load(), imageCalls.Load())
	}
	if response := mutationRequestForTest(s, "POST", "/api/v1/reports/clear", []byte("{}"), cookie, csrf); response.Code != 200 {
		t.Fatal("clear failed")
	}
	if got := requestForTest(s, "GET", avatar+"42", nil, cookie); got.Code != 404 {
		t.Error("avatar survived explicit clear")
	}
}

func TestReportArtReviewAttribution(t *testing.T) {
	for _, body := range []string{
		`{"MediaContainer":{"Metadata":[{"Review":[{"tag":"Well paced.","source":"Example","author":"A Critic"},{"text":"Anonymous"},{"text":"<html>","author":"A Critic"},{"text":"https://example.org/token","source":"Example"}]}]}}`,
		`<MediaContainer><Video><Review text="Well paced." source="Example" author="A Critic"/></Video></MediaContainer>`,
	} {
		decoded, err := readPlexPickContainer([]byte(body))
		if err != nil {
			t.Fatal(err)
		}
		result := reportReviews(decoded.items()[0].Reviews)
		if len(result) != 1 || result[0] != (reportReview{Author: "A Critic", Source: "Example", Text: "Well paced."}) {
			t.Fatalf("review attribution %+v", result)
		}
	}
}

func TestReportArtDropsUntrustedProxyResponses(t *testing.T) {
	var followed atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v2" {
			followed.Store(true)
			return
		}
		switch r.URL.Query().Get("img") {
		case "/library/metadata/1/thumb":
			http.Redirect(w, r, "/untrusted", http.StatusFound)
		case "/library/metadata/2/thumb":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("<svg onload='test()'></svg>"))
		case "/library/metadata/3/thumb":
			_, _ = w.Write([]byte("GIF89a" + strings.Repeat("x", maximumIntegrationResponseBytes)))
		}
	}))
	defer upstream.Close()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	values := map[string]any{"TautulliUrl": upstream.URL, "ApiKey": "fictional-key"}
	cache := (&reportArtCache{}).current("test")
	for _, id := range []string{"1", "2", "3"} {
		thumb := &reportThumbnail{path: "/library/metadata/" + id + "/thumb"}
		if b := cache.image(t.Context(), client, values, thumb, false); len(b) != 0 || len(thumb.data) != 0 {
			t.Errorf("unsafe response accepted for %s", id)
		}
	}
	if followed.Load() {
		t.Error("followed redirect on an authenticated proxy request")
	}
}

// Block real upstream I/O between the initial authorization and the response.
// Sessions can disappear even when Version is unchanged.
func TestReportArtConcurrentRefresh(t *testing.T) {
	const movie = "1:" + pickTestMovieID
	for _, tc := range []struct {
		path, change string
		status       int
	}{
		{"media", "unchanged", 200}, {"poster", "unchanged", 200}, {"avatar", "unchanged", 200},
		{"media", "changed", 404}, {"poster", "changed", 404}, {"media", "clear", 404},
		{"media", "reimport", 404}, {"avatar", "config", 404},
		{"media", "session-ended", 200}, {"poster", "session-ended", 404}, {"avatar", "session-ended", 404},
		{"media", "session-reused", 200}, {"poster", "session-reused", 404},
	} {
		t.Run(tc.path+"/"+tc.change, func(t *testing.T) {
			started, release := make(chan struct{}), make(chan struct{})
			var once sync.Once
			unblock := sync.OnceFunc(func() { close(release) })
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				q := r.URL.Query()
				cmd := q.Get("cmd")
				if tc.path == "media" && cmd == "get_metadata" && q.Get("rating_key") == pickTestMovieID || cmd == "pms_image_proxy" {
					once.Do(func() { close(started) })
					select {
					case <-release:
					case <-r.Context().Done():
						return
					}
				}
				var data any
				switch cmd {
				case "get_users":
					data = []any{map[string]any{"user_id": "43", "thumb": "https://plex.tv/users/fixture/avatar"}}
				case "get_metadata":
					key := q.Get("rating_key")
					title := "Synthetic Movie"
					if key == "7" {
						title = "Session Movie"
					}
					data = map[string]any{"section_id": 1, "rating_key": key, "media_type": "movie", "title": title, "thumb": "/library/metadata/" + key + "/thumb/44", "rating": "94%"}
				case "pms_image_proxy":
					_, _ = w.Write([]byte("GIF89a"))
					return
				default:
					http.NotFound(w, r)
					return
				}
				writeJSON(w, 200, map[string]any{"response": map[string]any{"result": "success", "data": data}})
			}))
			defer upstream.Close()
			defer unblock()
			s, root, cookie, csrf, _ := setupPickAPI(t)
			setIntegrationConfigValues(t, root, map[string]any{"TautulliUrl": upstream.URL, "PlexToken": "test-token", "PlexServerUrl": upstream.URL})
			before := *seedArtReport(t, s)
			before.Sessions = []reportRow{{Type: "movie", MediaID: "1:7", MediaTitle: "Session Movie", UserID: "43"}}
			if err := s.reports.save(&before); err != nil {
				t.Fatal(err)
			}
			response := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				path := "/api/v1/reports/" + tc.path
				if tc.path == "media" {
					body, _ := json.Marshal(map[string]any{"version": before.Version, "ids": []string{movie, "1:7"}})
					response <- mutationRequestForTest(s, "POST", path, body, cookie, csrf)
				} else {
					id := "1:7"
					if tc.path == "avatar" {
						id = "43"
					}
					response <- requestForTest(s, "GET", path+"?id="+id+"&version="+before.Version, nil, cookie)
				}
			}()
			select {
			case <-started:
			case rec := <-response:
				t.Fatalf("premature response %d: %s", rec.Code, rec.Body)
			case <-time.After(4 * time.Second):
				t.Fatal("lookup did not start")
			}
			next := before
			next.UpdatedAt = before.UpdatedAt.Add(time.Second)
			switch tc.change {
			case "session-ended":
				next.Sessions = nil
			case "session-reused":
				next.Sessions = []reportRow{{Type: "movie", MediaID: "1:7", MediaTitle: "Other movie", UserID: "43"}}
			case "changed":
				next.Rows = before.Rows[1:]
				next.Version = ""
			case "config":
				setIntegrationConfigValues(t, root, map[string]any{"IncludedLibraryIds": []string{"2"}})
			case "clear", "reimport":
				if err := s.invalidateReports(); err != nil {
					t.Fatal(err)
				}
			}
			if tc.change != "clear" {
				if err := s.reports.save(&next); err != nil {
					t.Fatal(err)
				}
			}
			unblock()
			rec := <-response
			if rec.Code != tc.status {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			if tc.status != 200 {
				return
			}
			if tc.path != "media" {
				if rec.Body.String() != "GIF89a" {
					t.Fatal("image unavailable")
				}
				return
			}
			var result struct{ Items []reportMedia }
			n := 2
			if strings.HasPrefix(tc.change, "session-") {
				n = 1
			}
			if json.Unmarshal(rec.Body.Bytes(), &result) != nil || len(result.Items) != n || result.Items[0].ID != movie || result.Items[0].Poster == "" || result.Items[0].Rating == nil || *result.Items[0].Rating != 9.4 || result.Items[0].Critic != nil {
				t.Fatalf("wrong session membership or score: %s", rec.Body)
			}
		})
	}
}

func TestReportArtVerifiedTautulliFallback(t *testing.T) {
	for _, mode := range []string{"complete", "missing", "unavailable", "partial", "image", "title", "section", "key", "deleted", "taut-key", "taut-title", "taut-type", "taut-guid", "taut-section", "taut-server", "taut-thumb", "unknown", "series"} {
		t.Run(mode, func(t *testing.T) {
			var fallback, proxy atomic.Int32
			const key = "71"
			const thumb = "/library/metadata/71/thumb/90"
			const alt = "/library/metadata/71/thumb/98"
			kind := "movie"
			if mode == "series" {
				kind = "show"
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/v2" {
					if r.Header.Get("X-Api-Key") != "test-key" || r.Header.Get("X-Plex-Token") != "" {
						t.Error("wrong Tautulli credentials")
					}
					q := r.URL.Query()
					if q.Get("cmd") == "pms_image_proxy" {
						proxy.Add(1)
						if q.Get("img") != alt {
							t.Errorf("unsafe alternate %q", q.Get("img"))
						}
						_, _ = w.Write([]byte("GIF89a"))
						return
					}
					if q.Get("cmd") != "get_metadata" || q.Get("rating_key") != key {
						t.Error("unexpected Tautulli lookup")
					}
					fallback.Add(1)
					m := map[string]any{"section_id": "1", "rating_key": key, "media_type": kind, "title": "Example", "thumb": alt, "rating": "8.6", "rating_image": "rottentomatoes://image.rating.ripe", "audience_rating": 9.7, "audience_rating_image": "rottentomatoes://image.rating.upright", "guid": "plex://movie/key", "server_id": "machine"}
					switch mode {
					case "taut-key":
						m["rating_key"] = "72"
					case "taut-guid":
						m["guid"] = "plex://movie/other"
					case "taut-title":
						m["title"] = "Other"
					case "taut-server":
						m["server_id"] = "other-machine"
					case "taut-section":
						m["section_id"] = "2"
					case "taut-type":
						m["media_type"] = "episode"
					case "taut-thumb":
						m["thumb"] = "/library/metadata/72/thumb/98"
					case "unknown":
						m["rating"] = "NaN"
						m["rating_image"] = ""
						delete(m, "audience_rating")
					case "series":
						m["rating_image"] = "imdb://image.rating"
					}
					writeJSON(w, 200, map[string]any{"response": map[string]any{"result": "success", "data": m}})
					return
				}
				if r.Header.Get("X-Plex-Token") != "test-token" || r.Header.Get("X-Api-Key") != "" {
					t.Error("wrong Plex credentials")
				}
				if r.URL.Path == "/photo/:/transcode" || r.URL.Path == thumb {
					_, _ = w.Write([]byte("<html>unavailable</html>"))
					return
				}
				if r.URL.Path != "/library/metadata/71" || r.URL.Query().Get("includeReviews") != "1" {
					t.Error("wrong Plex request")
				}
				m := map[string]any{"ratingKey": key, "type": kind, "title": "Example", "librarySectionID": "1", "guid": "plex://movie/key", "rating": 8.2, "ratingImage": "rottentomatoes://image.rating.ripe", "Review": []any{map[string]any{"author": "Reviewer", "text": "Good."}}}
				switch mode {
				case "missing":
					http.NotFound(w, r)
					return
				case "unavailable":
					http.Error(w, "unavailable", 503)
					return
				case "complete", "image":
					m["thumb"] = thumb
					m["audienceRatingImage"] = "rottentomatoes://image.rating.upright"
					m["audienceRating"] = 9.1
				case "title":
					m["title"] = "Other"
				case "section":
					m["librarySectionID"] = "2"
				case "key":
					m["ratingKey"] = "72"
				case "deleted":
					m["deletedAt"] = 123
				case "unknown":
					delete(m, "rating")
				}
				writeJSON(w, 200, map[string]any{"MediaContainer": map[string]any{"Metadata": []any{m}}})
			}))
			defer upstream.Close()
			client := newLANOnlyHTTPClient()
			defer client.CloseIdleConnections()
			base, err := parseLANBaseURL(upstream.URL)
			if err != nil {
				t.Fatal(err)
			}
			values := map[string]any{"ApiKey": "test-key", "TautulliUrl": upstream.URL, "PlexToken": "test-token"}
			catalog := &pickCatalog{ctx: t.Context(), client: client, base: base, token: "test-token", serverID: "machine", includeReviews: true, libraries: map[string]DiscoveredLibrary{"1": {ID: "1", Availability: "active", MediaType: kind}}}
			ref := reportMediaRef{id: "1:" + key, kind: kind, title: "Example"}
			item := loadReportMedia(t.Context(), client, values, catalog, ref)
			score := item.media
			switch mode {
			case "key", "section", "title", "deleted":
				if fallback.Load() != 0 || score.ID != "" || item.thumb != nil {
					t.Fatal("conflicting Plex identity fell through")
				}
				return
			case "taut-key", "taut-title", "taut-type", "taut-guid", "taut-section", "taut-server":
				if score.Critic == nil || *score.Critic != 82 || score.Audience != nil || item.thumb != nil {
					t.Fatal("conflicting Tautulli item merged")
				}
				return
			case "taut-thumb":
				if item.thumb != nil {
					t.Fatal("unrelated poster accepted")
				}
				return
			case "unknown":
				if score.Rating != nil || score.Critic != nil || score.Audience != nil {
					t.Fatal("invalid or mislabeled score")
				}
				return
			case "series":
				if score.IMDb == nil || *score.IMDb != 8.6 || score.Critic != nil || score.Rating != nil {
					t.Fatal("series rating unavailable or mislabeled")
				}
			case "complete", "image":
				if fallback.Load() != 0 || score.Audience == nil || *score.Audience != 91 || score.Critic == nil || *score.Critic != 82 {
					t.Fatal("complete Plex result must take priority")
				}
				if mode == "complete" {
					return
				}
			case "missing", "unavailable":
				if score.Critic == nil || *score.Critic != 86 || score.Audience == nil || *score.Audience != 97 || len(score.Reviews) != 0 {
					t.Fatal("fallback missed valid metadata")
				}
			case "partial":
				if score.Critic == nil || *score.Critic != 82 || score.Audience == nil || *score.Audience != 97 || len(score.Reviews) != 1 {
					t.Fatal("partial fallback overwrote Plex score or review")
				}
			}
			if item.thumb == nil {
				t.Fatal("missing thumbnail")
			}
			cache := (&reportArtCache{}).current("test")
			for range 2 {
				if string(cache.image(t.Context(), client, values, item.thumb, false)) != "GIF89a" {
					t.Fatal("no verified alternate image")
				}
			}
			if proxy.Load() != 1 || fallback.Load() != 1 {
				t.Fatalf("metadata/proxy calls %d/%d", fallback.Load(), proxy.Load())
			}
		})
	}
}

func TestReportArtPartialRetry(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/identity" {
			http.NotFound(w, r)
			return
		}
		m := map[string]any{"rating_key": 17, "section_id": 1, "media_type": "movie", "title": "Example", "rating": "94%", "rating_image": "rottentomatoes://image.rating.unverified"}
		if calls.Add(1) > 1 {
			m["thumb"] = "/library/metadata/17/thumb/15"
			m["rating_image"] = "rottentomatoes://image.rating.upright"
		}
		writeJSON(w, 200, map[string]any{"response": map[string]any{"result": "success", "data": m}})
	}))
	defer upstream.Close()
	values := map[string]any{"TautulliUrl": upstream.URL, "ApiKey": "test-key", "PlexToken": "test-token", "PlexServerUrl": upstream.URL}
	cache := (&reportArtCache{}).current("test")
	ref := reportMediaRef{id: "1:17", kind: "movie", title: "Example"}
	lookup := func() reportMedia {
		t.Helper()
		items := cache.lookup(t.Context(), values, []reportMediaRef{ref}, "version")
		if len(items) != 1 {
			t.Fatal("missing matched title")
		}
		return items[0]
	}
	for range 2 {
		first := lookup()
		if first.Poster != "" || first.Audience != nil || first.Critic != nil || first.Rating != nil {
			t.Fatal("unexpected media fields")
		}
	}
	item := cache.media[ref]
	if calls.Load() != 1 || item.retryAt.IsZero() || time.Until(item.retryAt) > 30*time.Second {
		t.Fatal("partial match did not receive a short retry interval")
	}
	item.retryAt = time.Now().Add(-time.Second)
	cache.media[ref] = item
	next := lookup()
	if next.Poster == "" || next.Audience == nil || *next.Audience != 94 || next.Critic != nil || calls.Load() != 2 {
		t.Fatal("partial title did not recover")
	}
}

func TestReportEpisodeRatings(t *testing.T) {
	var lookups atomic.Int32
	var mode atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/identity":
			http.NotFound(w, r) // Exercise Tautulli-only operation via the batch endpoint.
		case "/api/v2":
			if r.URL.Query().Get("cmd") != "get_metadata" || r.URL.Query().Get("rating_key") != "222" || r.Header.Get("X-Api-Key") != "test-key" {
				t.Error("unexpected Tautulli episode request")
			}
			lookups.Add(1)
			m := map[string]any{
				"media_type": "episode", "title": "Pilot", "section_id": 2, "rating_key": "222", "grandparent_rating_key": 220,
				"thumb": "/library/metadata/222/thumb/7", "audience_rating_image": "imdb://image.rating", "audience_rating": "7.4",
			}
			switch mode.Load() {
			case 1:
				m["grandparent_rating_key"] = 999
			case 2:
				m["media_type"] = "show"
			case 3:
				m["rating"], m["audience_rating_image"] = 8.9, "themoviedb://image.rating"
			}
			writeJSON(w, 200, map[string]any{"response": map[string]any{"result": "success", "data": m}})
		case "/library/metadata/222":
			if r.Header.Get("X-Plex-Token") != "test-token" || r.URL.Query().Has("includeReviews") {
				t.Error("unexpected Plex episode request")
			}
			m := map[string]any{
				"type": "episode", "title": "Pilot", "librarySectionID": "2", "ratingKey": 222, "grandparentRatingKey": "220",
				"thumb": "/library/metadata/222/thumb/2", "rating": 9.7, "ratingImage": "themoviedb://image.rating",
				"Rating": []any{map[string]any{"image": "imdb://image.rating", "value": 8.2}},
			}
			switch mode.Load() {
			case 4:
				m["grandparentRatingKey"] = "221"
			case 5:
				delete(m, "Rating")
			}
			writeJSON(w, 200, map[string]any{"MediaContainer": map[string]any{"Metadata": []any{m}}})
		default:
			t.Error("unscoped episode metadata or artwork request")
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	s, root, cookie, csrf, _ := setupPickAPI(t)
	setIntegrationConfigValues(t, root, map[string]any{"TautulliUrl": upstream.URL, "PlexServerUrl": upstream.URL, "ApiKey": "test-key"})
	snap := seedArtReport(t, s)
	payload, _ := json.Marshal(map[string]any{"ids": []string{"2:222", "2:222", "2:333", "3:222"}, "version": snap.Version})
	for range 2 {
		rec := mutationRequestForTest(s, "POST", "/api/v1/reports/media", payload, cookie, csrf)
		if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"items":[{"id":"2:222","imdb":7.4,"poster":""}]}` {
			t.Fatalf("unexpected episode batch %d: %s", rec.Code, rec.Body)
		}
	}
	if lookups.Load() != 1 {
		t.Fatal("episode metadata not cached and deduplicated")
	}
	if got := requestForTest(s, "GET", "/api/v1/reports/poster?version="+snap.Version+"&id=2:222", nil, cookie); got.Code != 404 {
		t.Fatal("a rating lookup authorized an episode thumbnail")
	}
	values, _ := s.reportConfig()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	ref, _ := reportArtRef(snap, "2:222")
	for _, scenario := range []int32{1, 2, 3} {
		mode.Store(scenario)
		item := loadReportMedia(t.Context(), client, values, nil, ref)
		if item.media.IMDb != nil || item.media.Rating != nil || item.thumb != nil {
			t.Fatalf("unverified episode metadata in mode %d", scenario)
		}
	}
	base, err := parseLANBaseURL(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	catalog := &pickCatalog{ctx: t.Context(), client: client, base: base, token: "test-token", libraries: snap.Libraries}
	before := lookups.Load()
	for _, scenario := range []int32{0, 4, 5} {
		mode.Store(scenario)
		item := loadReportMedia(t.Context(), client, values, catalog, ref)
		switch scenario {
		case 0:
			if item.media.IMDb == nil || *item.media.IMDb != 8.2 || item.thumb != nil || lookups.Load() != before {
				t.Fatal("Plex episode IMDb not preferred")
			}
		case 4:
			if item.media.ID != "" || lookups.Load() != before {
				t.Fatal("conflicting parent fell through to Tautulli")
			}
		case 5:
			if item.media.IMDb == nil || *item.media.IMDb != 7.4 || lookups.Load() != before+1 {
				t.Fatal("missing Plex score did not fall back to verified episode IMDb")
			}
		}
	}
}

func TestReportArtMovieRecovery(t *testing.T) {
	const guid = "plex://movie/abcdef012345678900001234"
	const other = "plex://movie/abcdef012345678900001235"
	const title = "An Example"
	source := reportSource{now: time.Now()}
	lib := DiscoveredLibrary{ID: "1", MediaType: "movie", Availability: "active"}
	history := map[string]any{"media_type": "movie", "rating_key": "71", "title": title, "guid": guid}
	row, ok := source.row(history, lib, false)
	if !ok || row.movieProof == "" {
		t.Fatal("missing private identity proof")
	}
	snap := reportSnapshot{Libraries: map[string]DiscoveredLibrary{"1": lib}, Rows: []reportRow{row}}
	encoded, _ := json.Marshal(snap)
	ref, ok := reportArtRef(&snap, "1:71")
	if !ok || ref.movieProof == "" {
		t.Fatal("no historical reference")
	}
	snap.Rows[0].movieProof = ""
	without, _ := json.Marshal(snap)
	if string(encoded) != string(without) || strings.Contains(string(encoded), guid) {
		t.Fatal("identity proof escaped private memory")
	}
	snap.Rows[0] = row
	another := row
	another.movieProof = reportMovieProof(other)
	snap.Rows = append(snap.Rows, another)
	if _, ok := reportArtRef(&snap, "1:71"); ok {
		t.Fatal("accepted multiple movie identities for one key")
	}
	for _, mode := range []string{"same", "missing", "empty", "missing-proof", "unavailable", "old-conflict", "wrong-library", "incomplete", "duplicates", "wrong-guid", "changed-title", "new-conflict", "new-key-fallback"} {
		t.Run(mode, func(t *testing.T) {
			var searches, newDetails, taut atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				path := r.URL.Path
				key := "73"
				if path == "/library/metadata/71" {
					key = "71"
				}
				m := map[string]any{"ratingKey": key, "type": "movie", "title": title, "guid": guid, "thumb": "/library/metadata/" + key + "/thumb/91", "ratingImage": "rottentomatoes://image.rating.ripe", "rating": 9.4, "audienceRatingImage": "rottentomatoes://image.rating.upright", "audienceRating": 9.3}
				result := map[string]any{"librarySectionID": "1", "Metadata": []any{m}}
				switch path {
				case "/library/metadata/71":
					switch mode {
					case "same":
					case "unavailable":
						http.Error(w, "temporary", 503)
						return
					case "old-conflict":
						m["guid"] = other
					case "empty":
						result["Metadata"] = []any{}
					default:
						http.NotFound(w, r)
						return
					}
				case "/library/sections/1/all":
					searches.Add(1)
					if r.URL.Query().Get("title") != title || r.URL.Query().Get("type") != "1" || r.Header.Get("X-Plex-Container-Size") != "12" {
						t.Error("unbounded search")
					}
					switch mode {
					case "wrong-library":
						m["librarySectionID"] = "2"
					case "incomplete":
						result["totalSize"] = 22
					case "duplicates":
						result["Metadata"] = []any{m, m}
					case "wrong-guid":
						m["guid"] = other
					case "changed-title":
						m["title"] = "Another Example"
					}
				case "/library/metadata/73":
					newDetails.Add(1)
					m["Review"] = []any{map[string]any{"author": "Critic", "text": "Excellent."}}
					if mode == "new-conflict" {
						m["guid"] = other
					}
					if mode == "new-key-fallback" {
						delete(m, "thumb")
					}
				case "/api/v2":
					taut.Add(1)
					if mode != "new-key-fallback" {
						http.NotFound(w, r)
						return
					}
					if r.URL.Query().Get("cmd") != "get_metadata" || r.URL.Query().Get("rating_key") != "73" {
						t.Error("did not use verified replacement key")
					}
					writeJSON(w, 200, map[string]any{"response": map[string]any{"result": "success", "data": map[string]any{"section_id": 1, "media_type": "movie", "title": title, "guid": guid, "rating_key": 73, "thumb": "/library/metadata/73/thumb/91"}}})
					return
				default:
					t.Error("out-of-scope network request")
					http.NotFound(w, r)
					return
				}
				writeJSON(w, 200, map[string]any{"MediaContainer": result})
			}))
			defer server.Close()
			base, err := parseLANBaseURL(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			client := newLANOnlyHTTPClient()
			defer client.CloseIdleConnections()
			catalog := &pickCatalog{ctx: t.Context(), client: client, base: base, token: "test-token", serverID: "machine", includeReviews: true, libraries: map[string]DiscoveredLibrary{"1": lib, "2": {ID: "2", MediaType: "movie", Availability: "active"}}}
			evidence := ref
			if mode == "missing-proof" {
				evidence.movieProof = ""
			}
			item := loadReportMedia(t.Context(), client, map[string]any{"TautulliUrl": server.URL, "ApiKey": "test-key"}, catalog, evidence)
			switch mode {
			case "same":
				if searches.Load() != 0 || taut.Load() != 0 || newDetails.Load() != 0 || item.thumb == nil {
					t.Fatal("happy path incurred additional work")
				}
				return
			case "missing", "empty", "new-key-fallback":
				if item.media.ID != ref.id || item.media.Critic == nil || *item.media.Critic != 94 || item.thumb == nil || item.thumb.path != "/library/metadata/73/thumb/91" || len(item.media.Reviews) != 1 || newDetails.Load() != 1 || searches.Load() != 1 {
					t.Fatal("missing authorized replacement")
				}
				return
			case "old-conflict", "missing-proof", "unavailable":
				if searches.Load() != 0 {
					t.Error("searched despite no proof of an absent key")
				}
			case "new-conflict":
				if newDetails.Load() != 1 {
					t.Error("did not verify new item")
				}
			default:
				if newDetails.Load() != 0 {
					t.Error("looked up an unverified key")
				}
			}
			if item.media.ID != "" || item.thumb != nil {
				t.Fatal("unverified recovery")
			}
		})
	}
}
