package manager

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
)

const pickTestMovieID = "9007199254740993"

type pickMockState struct {
	archived         atomic.Bool
	switched         atomic.Bool
	reused           atomic.Bool
	deleted          atomic.Bool
	oversized        atomic.Bool
	redirect         atomic.Bool
	metadataRequests atomic.Int64
	outOfScopeSearch atomic.Bool
}

func setupPickAPI(t *testing.T) (*Server, string, *http.Cookie, string, *pickMockState) {
	t.Helper()
	state := &pickMockState{}
	plex := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Plex-Token") != "fictional-pick-auth" || r.URL.Query().Has("X-Plex-Token") {
			t.Error("Plex lookup did not keep credentials in the header")
		}
		movie := map[string]any{
			"type": "movie", "ratingKey": json.Number(pickTestMovieID), "title": "Synthetic Movie", "year": 2020,
			"guid": "plex://movie/synthetic", "thumb": "/library/metadata/" + pickTestMovieID + "/thumb/42",
			"rating": 9.5, "ratingImage": "rottentomatoes://image.rating.ripe",
			"Rating": []map[string]any{{"image": "rottentomatoes://image.rating.upright", "value": 8.6, "type": "audience"}},
		}
		if state.reused.Load() {
			movie["guid"] = "plex://movie/different"
		}
		if state.deleted.Load() {
			movie["deletedAt"] = 1700000000
		}
		show := map[string]any{
			"type": "show", "title": "Synthetic Show", "guid": "plex://show/synthetic", "ratingKey": "220",
			"rating": 8.5, "ratingImage": "imdb://image.rating",
		}
		numericTitle := map[string]any{"type": "movie", "ratingKey": "140", "title": pickTestMovieID, "guid": "plex://movie/numeric-title"}
		send := func(section int, items ...map[string]any) {
			writeJSON(w, http.StatusOK, map[string]any{"MediaContainer": map[string]any{
				"librarySectionID": section, "Metadata": items,
			}})
		}
		switch r.URL.Path {
		case "/identity":
			identity := "pick-machine"
			if state.switched.Load() {
				identity = "other-machine"
			}
			writeJSON(w, http.StatusOK, map[string]any{"MediaContainer": map[string]any{"machineIdentifier": identity}})
		case "/library/sections":
			writeJSON(w, http.StatusOK, map[string]any{"MediaContainer": map[string]any{"Directory": []map[string]any{
				{"key": "1", "type": "movie"}, {"key": 2, "type": "show"}, {"key": "3", "type": "movie"},
			}}})
		case "/library/sections/1/all":
			title := r.URL.Query().Get("title")
			if title == "" || r.URL.Query().Get("type") != "1" || r.URL.Query().Get("limit") != "12" {
				t.Error("Movie search was not explicitly limited and title-filtered")
			}
			if title == pickTestMovieID {
				send(1, numericTitle)
			} else if title == "9" {
				send(1, map[string]any{"type": "movie", "ratingKey": "190", "title": "9", "guid": "plex://movie/one-digit-title"})
			} else {
				send(1, movie)
			}
		case "/library/sections/2/all":
			if r.URL.Query().Get("title") == "" || r.URL.Query().Get("type") != "2" {
				t.Error("TV search was not explicitly title-filtered")
			}
			send(2, show)
		case "/library/metadata/" + pickTestMovieID:
			state.metadataRequests.Add(1)
			if state.redirect.Load() {
				http.Redirect(w, r, "/should-not-follow", http.StatusTemporaryRedirect)
				return
			}
			send(1, movie)
		case "/library/metadata/140":
			send(1, numericTitle)
		case "/library/metadata/220":
			send(2, show)
		case "/library/metadata/221":
			send(2, map[string]any{"type": "season", "ratingKey": "221", "parentRatingKey": "220"})
		case "/library/metadata/222":
			send(2, map[string]any{"type": "episode", "ratingKey": "222", "grandparentRatingKey": 220})
		case "/library/metadata/223":
			send(3, map[string]any{"type": "episode", "ratingKey": "223", "grandparentRatingKey": 220})
		case "/library/metadata/330":
			send(3, map[string]any{"type": "movie", "ratingKey": "330", "title": "Excluded Private Title", "guid": "plex://movie/excluded"})
		case "/library/metadata/" + pickTestMovieID + "/thumb/42":
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write([]byte("GIF89a"))
			if state.oversized.Load() {
				_, _ = w.Write([]byte(strings.Repeat("x", maximumIntegrationResponseBytes)))
			}
		case "/library/sections/3/all", "/hubs/search", "/search":
			state.outOfScopeSearch.Store(true)
			http.NotFound(w, r)
		case "/should-not-follow":
			t.Error("Plex lookup followed an upstream redirect")
			http.NotFound(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(plex.Close)

	tautulli := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v2" || r.Header.Get("X-Api-Key") != "fictional-pick-api" || r.URL.Query().Has("apikey") {
			t.Error("Tautulli lookup did not use the configured endpoint and header")
		}
		movie := map[string]any{
			"section_id": 1, "section_name": "Synthetic Movies", "section_type": "movie",
			"is_active": 1, "is_archived": state.archived.Load(), "server_id": "pick-machine", "deleted_section": 0,
		}
		show := map[string]any{
			"section_id": 2, "section_name": "Synthetic TV", "section_type": "show",
			"is_active": 1, "is_archived": 0, "server_id": "pick-machine", "deleted_section": 0,
		}
		excluded := map[string]any{
			"section_id": 3, "section_name": "Excluded Private Library", "section_type": "movie",
			"is_active": 1, "is_archived": 0, "server_id": "pick-machine", "deleted_section": 0,
		}
		stale := map[string]any{
			"section_id": 1, "section_name": "Stale Previous Library", "section_type": "movie",
			"is_active": 0, "is_archived": 0, "server_id": "other-machine", "deleted_section": 0,
		}
		var data any
		switch r.URL.Query().Get("cmd") {
		case "get_server_identity":
			data = map[string]any{"machine_identifier": "pick-machine"}
		case "get_server_info":
			data = map[string]any{"pms_url": plex.URL, "pms_identifier": "pick-machine"}
		case "get_libraries":
			data = []any{movie, show, excluded}
		case "get_library_names":
			data = []any{movie, stale, show, excluded}
		case "get_libraries_table":
			data = map[string]any{"recordsTotal": 4, "recordsFiltered": 4, "data": []any{movie, stale, show, excluded}}
		default:
			http.NotFound(w, r)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"response": map[string]any{"result": "success", "data": data}})
	}))
	t.Cleanup(tautulli.Close)
	root := integrationConfigRoot(t, tautulli.URL, "fictional-pick-api", plex.URL, "fictional-pick-auth")
	setIntegrationConfigValues(t, root, map[string]any{"IncludedLibraryIds": []string{"1", "2"}})
	server, err := New(Options{DataDir: t.TempDir(), TautWeeklyRoot: root, RuntimeRoot: root, Version: "test"})
	if err != nil {
		t.Fatal(err)
	}
	session, err := server.auth.newSession()
	if err != nil {
		t.Fatal(err)
	}
	return server, root, &http.Cookie{Name: sessionCookieName, Value: session.Token}, session.CSRFToken, state
}

func TestPickSearchAndSavedSelectionAPI(t *testing.T) {
	server, root, cookie, csrf, state := setupPickAPI(t)
	searchURL := "/api/v1/pick/search"
	selectionURL := "/api/v1/pick/selection"
	if response := requestForTest(server, http.MethodPost, searchURL, strings.NewReader(`{"q":"Synthetic"}`), nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous search returned %d", response.Code)
	}
	if response := mutationRequestForTest(server, http.MethodPost, searchURL, []byte(`{"q":"Synthetic"}`), cookie, ""); response.Code != http.StatusForbidden {
		t.Fatalf("search without CSRF returned %d", response.Code)
	}
	search := func(query string, status int) []pickCandidate {
		t.Helper()
		payload, _ := json.Marshal(pickSearchRequest{Query: query})
		response := mutationRequestForTest(server, http.MethodPost, searchURL, payload, cookie, csrf)
		if response.Code != status || response.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("search status %d, wanted %d: %s", response.Code, status, response.Body)
		}
		for _, private := range []string{"fictional-pick-auth", "fictional-pick-api", "not-forwarded", "Excluded Private", "127.0.0.1"} {
			if strings.Contains(response.Body.String(), private) {
				t.Fatalf("search leaked %q", private)
			}
		}
		var result pickSearchResponse
		if status == http.StatusOK && json.Unmarshal(response.Body.Bytes(), &result) != nil {
			t.Fatal("invalid API response")
		}
		return result.Items
	}
	response := requestForTest(server, http.MethodGet, selectionURL, nil, cookie)
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"item":null}` {
		t.Fatalf("legacy editor had a selection: %s", response.Body)
	}
	configView := ReadConfigEditor(root)
	if editorField(t, configView, "PickOfTheWeekEnabled").Value != false || editorField(t, configView, "PickOfTheWeekStack").Value != true {
		t.Fatal("pick defaults changed legacy behavior")
	}
	items := search(pickTestMovieID, http.StatusOK)
	if len(items) != 2 || items[0].RatingKey != pickTestMovieID || items[1].RatingKey != "140" ||
		items[1].Title != pickTestMovieID || items[0].Critic == nil || *items[0].Critic != 95 || items[0].Audience == nil || *items[0].Audience != 86 {
		t.Fatalf("exact ID, numeric title, or movie ratings lost: %+v", items)
	}
	movie := items[0]
	if items = search("9", http.StatusOK); len(items) != 1 || items[0].Title != "9" {
		t.Fatalf("single-digit movie title missing: %+v", items)
	}
	for _, query := range []string{"221", "222", "https://app.plex.tv/desktop/#!/server/pick-machine/details?key=%2Flibrary%2Fmetadata%2F222&X-Plex-Token=not-forwarded"} {
		items = search(query, http.StatusOK)
		if len(items) != 1 || items[0].RatingKey != "220" || items[0].Type != "show" || items[0].IMDb == nil || *items[0].IMDb != 8.5 {
			t.Fatalf("allowed child query did not resolve its show: %+v", items)
		}
	}
	for _, query := range []string{"330", "223", "https://app.plex.tv/desktop/#!/server/other-machine/details?key=%2Flibrary%2Fmetadata%2F222",
		"https://example.org/library/metadata/" + pickTestMovieID,
		"https://app.plex.tv/desktop/#!/server/pick-machine/details?ratingKey=220&ratingKey=330"} {
		if items = search(query, http.StatusOK); len(items) != 0 {
			t.Fatalf("ineligible query exposed %d results", len(items))
		}
	}
	if state.outOfScopeSearch.Load() {
		t.Fatal("search requested an excluded library or a server-wide index")
	}

	getPoster := func(target string, status int) {
		t.Helper()
		response := requestForTest(server, http.MethodGet, target, nil, cookie)
		if response.Code != status || response.Header().Get("Cache-Control") != "no-store" ||
			(status == http.StatusOK && (response.Header().Get("Content-Type") != "image/gif" || response.Body.String() != "GIF89a")) {
			t.Fatalf("poster status %d, wanted %d", response.Code, status)
		}
	}
	getPoster(movie.PosterURL, http.StatusOK)
	state.reused.Store(true)
	getPoster(movie.PosterURL, http.StatusNotFound)
	state.reused.Store(false)
	state.oversized.Store(true)
	getPoster(movie.PosterURL, http.StatusNotFound)
	state.oversized.Store(false)
	if response := requestForTest(server, http.MethodGet, movie.PosterURL, nil, nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous poster request returned %d", response.Code)
	}
	state.archived.Store(true)
	getPoster(movie.PosterURL, http.StatusNotFound)
	if len(search("Synthetic Movie", http.StatusOK)) != 0 {
		t.Fatal("archived movie remained searchable")
	}
	state.archived.Store(false)
	state.switched.Store(true)
	search("Synthetic", http.StatusServiceUnavailable)
	state.switched.Store(false)
	state.redirect.Store(true)
	search(pickTestMovieID, http.StatusServiceUnavailable)
	state.redirect.Store(false)
	state.deleted.Store(true)
	if len(search("Synthetic Movie", http.StatusOK)) != 0 {
		t.Fatal("trashed movie remained searchable")
	}
	state.deleted.Store(false)

	save := func(request ConfigSaveRequest, status int) {
		t.Helper()
		raw, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		response := mutationRequestForTest(server, http.MethodPut, "/api/v1/config", raw, cookie, csrf)
		if response.Code != status {
			t.Fatalf("save status %d, wanted %d: %s", response.Code, status, response.Body)
		}
	}
	request := validConfigSaveRequest(t, configView)
	request.Values["PickOfTheWeekEnabled"] = json.RawMessage(`true`)
	request.Values["PickOfTheWeekStack"] = json.RawMessage(`false`)
	request.Values["PickOfTheWeekSelection"], _ = json.Marshal(movie.pickSelection)
	request.Values["PickOfTheWeekStars"] = json.RawMessage(`4`)
	request.Values["PickOfTheWeekReview"] = json.RawMessage(`"Line one\r\nA <plain text> review"`)
	request.Values["PickOfTheWeekStackedBorderColor"] = json.RawMessage(`"#aabbcc"`)
	request.Values["PickOfTheWeekStackedBorderOpacity"] = json.RawMessage(`0`)
	state.reused.Store(true)
	save(request, http.StatusUnprocessableEntity)
	state.reused.Store(false)
	request.Values["IncludedLibraryIds"] = json.RawMessage(`["2"]`)
	save(request, http.StatusUnprocessableEntity)
	request.Values["IncludedLibraryIds"] = json.RawMessage(`["1","2"]`)
	save(request, http.StatusOK)
	stored, raw, _, _ := readConfigDocument(root)
	pick, _ := stored["PickOfTheWeek"].(map[string]any)
	if pick["Enabled"] != true || pick["ShowAutomatic"] != false || pick["Stars"] != json.Number("4") ||
		pick["Review"] != "Line one\nA <plain text> review" || pick["StackedBorderColor"] != "#aabbcc" ||
		pick["StackedBorderOpacity"] != json.Number("0") || !pickSelectionMatches(pickSelectionFromDisk(pick["Selection"]), &movie.pickSelection) ||
		strings.Contains(string(raw), "PickOfTheWeekSelection") || strings.Contains(string(raw), "Synthetic Movie") {
		t.Fatalf("unexpected stored pick: %+v", pick)
	}
	response = requestForTest(server, http.MethodGet, selectionURL, nil, cookie)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), pickTestMovieID) {
		t.Fatalf("saved title missing: %s", response.Body)
	}
	getPoster(movie.PosterURL, http.StatusNotFound) // URL from the previous configuration revision.
	state.reused.Store(true)
	response = requestForTest(server, http.MethodGet, selectionURL, nil, cookie)
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"item":null}` {
		t.Fatalf("reused rating key returned media: %s", response.Body)
	}
	before := state.metadataRequests.Load()
	edit := validConfigSaveRequest(t, ReadConfigEditor(root))
	edit.Values["PickOfTheWeekEnabled"] = json.RawMessage(`false`)
	save(edit, http.StatusOK)
	afterDisable := ReadConfigEditor(root)
	if editorField(t, afterDisable, "PickOfTheWeekSelection").Value == nil || editorField(t, afterDisable, "PickOfTheWeekStackedBorderOpacity").Value != int64(0) {
		t.Fatal("disabling discarded saved selection or border")
	}
	clear := validConfigSaveRequest(t, afterDisable)
	clear.Values["PickOfTheWeekSelection"] = json.RawMessage(`null`)
	clear.Values["PickOfTheWeekStars"] = json.RawMessage(`0`)
	save(clear, http.StatusOK)
	afterClear := ReadConfigEditor(root)
	if state.metadataRequests.Load() != before || editorField(t, afterClear, "PickOfTheWeekSelection").Value != nil ||
		editorField(t, afterClear, "PickOfTheWeekStars").Value != int64(0) {
		t.Fatal("disabling or clearing required a Plex lookup or retained cleared fields")
	}
}

func TestPlexXMLPickIDsAndTypedURLs(t *testing.T) {
	base, err := url.Parse("http://plex.local:32400/prefix")
	if err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{
		"http://plex.local:32400/prefix/library/metadata/9007199254740993?X-Plex-Token=fictional",
		"/library/metadata/9007199254740993",
		"https://app.plex.tv/desktop/#!/server/pick-machine/details?ratingKey=9007199254740993",
	} {
		if got := pickRatingKeyFromURL(query, "pick-machine", base); got != pickTestMovieID {
			t.Fatalf("exact URL key changed: %q", got)
		}
	}
	raw := []byte(`<MediaContainer librarySectionID="2"><Directory ratingKey="9007199254740993" type="show" title="Synthetic Show" guid="plex://show/fixture" year="2026"><Rating image="imdb://image.rating" value="8.5"/></Directory></MediaContainer>`)
	container, err := readPlexPickContainer(raw)
	if err != nil {
		t.Fatal(err)
	}
	items := container.items()
	if len(items) != 1 || string(items[0].RatingKey) != pickTestMovieID || container.Section != "2" || len(items[0].Ratings) != 1 {
		t.Fatalf("XML identity and ratings not decoded: %+v", container)
	}
}
