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
		{MediaID: "2:220", MediaTitle: "Synthetic Show", Title: "Season 1, Episode 2", Type: "episode", UserID: "12"},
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
