package manager

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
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
	transcode        atomic.Bool
	redirect         atomic.Bool
	detailMode       atomic.Int32
	noNumericTitle   atomic.Bool
	titleMode        atomic.Int32
	incompleteProof  atomic.Bool
	showSearchStart  chan struct{}
	metadataRequests atomic.Int64
	outOfScopeSearch atomic.Bool
}

func setupPickAPI(t *testing.T) (*Server, string, *http.Cookie, string, *pickMockState) {
	t.Helper()
	state := &pickMockState{showSearchStart: make(chan struct{})}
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
			limit := r.URL.Query().Get("limit")
			if title == "" || r.URL.Query().Get("type") != "1" || (limit != "" && limit != "12") ||
				r.Header.Get("X-Plex-Container-Start") != "0" || r.Header.Get("X-Plex-Container-Size") != "12" {
				t.Error("Movie search was not explicitly limited and title-filtered")
			}
			switch state.titleMode.Load() {
			case 1, 2:
				total := 18
				count := total
				if state.titleMode.Load() == 2 {
					count = 12
					w.Header().Set("X-Plex-Container-Start", "0")
					w.Header().Set("X-Plex-Container-Total-Size", strconv.Itoa(total))
				}
				var items []map[string]any
				for i := range count {
					suffix := strconv.Itoa(i)
					name := "Synthetic Saga " + suffix
					if i == count-1 {
						name = "Synthetic Saga"
					}
					items = append(items, map[string]any{"ratingKey": 2000 + i, "type": "movie", "title": name, "guid": "plex://movie/saga-" + suffix})
				}
				send(1, items...)
				return
			case 4:
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			case 5:
				// The mock waits for the other eligible library to verify that
				// independent title requests actually run in parallel.
				select {
				case <-state.showSearchStart:
				case <-r.Context().Done():
					return
				}
			}
			if title == pickTestMovieID {
				if state.noNumericTitle.Load() {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				send(1, numericTitle)
			} else if title == "9" {
				send(1, map[string]any{"type": "movie", "ratingKey": "190", "title": "9", "guid": "plex://movie/one-digit-title"})
			} else {
				if limit == "" && state.incompleteProof.Load() {
					w.Header().Set("X-Plex-Container-Total-Size", "2")
				}
				if state.detailMode.Load() == 4 {
					delete(movie, "guid")
					movie["Guid"] = []map[string]string{{"id": "imdb://tt123"}}
				}
				send(1, movie)
			}
		case "/library/sections/2/all":
			if r.URL.Query().Get("title") == "" || r.URL.Query().Get("type") != "2" ||
				r.Header.Get("X-Plex-Container-Start") != "0" || r.Header.Get("X-Plex-Container-Size") != "12" {
				t.Error("TV search was not explicitly title-filtered")
			}
			switch state.titleMode.Load() {
			case 3, 4:
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			case 5:
				close(state.showSearchStart)
				<-r.Context().Done()
				return
			}
			send(2, show)
		case "/library/metadata/" + pickTestMovieID:
			state.metadataRequests.Add(1)
			if state.redirect.Load() {
				http.Redirect(w, r, "/should-not-follow", http.StatusTemporaryRedirect)
				return
			}
			movie["Guid"] = []map[string]string{{"id": "imdb://tt123"}, {"id": "tmdb://456"}}
			switch state.detailMode.Load() {
			case 1, 4:
				delete(movie, "guid")
				writeJSON(w, http.StatusOK, map[string]any{"MediaContainer": map[string]any{"Metadata": []any{movie}}})
			case 2:
				movie["librarySectionKey"] = "/library/sections/3"
				send(1, movie)
			case 3:
				thumb := movie["thumb"]
				delete(movie, "thumb")
				movie["Image"] = []map[string]any{{"type": "coverPoster", "url": thumb}}
				writeJSON(w, http.StatusOK, map[string]any{"MediaContainer": map[string]any{
					"librarySectionKey": "/library/sections/1", "Video": []any{movie},
				}})
			default:
				send(1, movie)
			}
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
		case "/library/metadata/224":
			writeJSON(w, http.StatusOK, map[string]any{"MediaContainer": map[string]any{
				"Metadata": []any{map[string]any{"type": "episode", "ratingKey": "224", "grandparentRatingKey": 220}},
			}})
		case "/library/metadata/330":
			send(3, map[string]any{"type": "movie", "ratingKey": "330", "title": "Excluded Private Title", "guid": "plex://movie/excluded"})
		case "/library/metadata/" + pickTestMovieID + "/thumb/42":
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write([]byte("GIF89a"))
			if state.oversized.Load() {
				_, _ = w.Write([]byte(strings.Repeat("x", maximumIntegrationResponseBytes)))
			}
		case "/photo/:/transcode":
			if !state.transcode.Load() {
				http.NotFound(w, r)
				return
			}
			params := r.URL.Query()
			if params.Get("url") != "/library/metadata/"+pickTestMovieID+"/thumb/42" ||
				params.Get("width") != "360" || params.Get("height") != "540" || params.Get("minSize") != "1" {
				t.Error("Plex transcode was not constrained to a small rendition of the selected poster")
			}
			_, _ = w.Write([]byte("GIF89a"))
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
	for _, query := range []string{"330", "223", "224", "https://app.plex.tv/desktop/#!/server/other-machine/details?key=%2Flibrary%2Fmetadata%2F222",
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
	state.transcode.Store(true)
	getPoster(movie.PosterURL, http.StatusOK)
	state.transcode.Store(false)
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
	search("/library/metadata/"+pickTestMovieID, http.StatusServiceUnavailable)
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

func TestPickSaveRequiresSelectedTitle(t *testing.T) {
	const enabledField = "PickOfTheWeekEnabled"
	const selectionField = "PickOfTheWeekSelection"
	const requiredMessage = "Choose a Plex title from the search results."
	server, root, cookie, csrf, state := setupPickAPI(t)
	save := func(request ConfigSaveRequest, wantStatus int, wantError string) {
		t.Helper()
		body, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		response := mutationRequestForTest(server, http.MethodPut, "/api/v1/config", body, cookie, csrf)
		if response.Code != wantStatus {
			t.Fatalf("save returned %d, want %d: %s", response.Code, wantStatus, response.Body)
		}
		if wantError != "" {
			var result apiError
			if json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Error.Fields[selectionField] != wantError {
				t.Fatalf("save did not report %q on %s: %s", wantError, selectionField, response.Body)
			}
			if ReadConfigEditor(root).Revision != request.ExpectedRevision {
				t.Fatal("rejected save changed the configuration")
			}
		}
	}

	enable := validConfigSaveRequest(t, ReadConfigEditor(root))
	enable.Values[enabledField] = json.RawMessage(`true`)
	delete(enable.Values, selectionField)
	save(enable, http.StatusUnprocessableEntity, requiredMessage)
	enable.Values[selectionField] = json.RawMessage(`null`)
	save(enable, http.StatusUnprocessableEntity, requiredMessage)
	enable.Values[selectionField] = json.RawMessage(`"Synthetic Movie"`)
	save(enable, http.StatusUnprocessableEntity, "Choose a movie or TV show from the Plex results, or clear the selection.")
	if state.metadataRequests.Load() != 0 {
		t.Fatal("missing or malformed selection made a Plex metadata request")
	}

	stored, _, _, _ := readConfigDocument(root)
	stored[pickConfigKey] = map[string]any{"Enabled": true}
	raw, err := json.Marshal(stored)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	response := requestForTest(server, http.MethodGet, "/api/v1/config/editor", nil, cookie)
	var legacy ConfigEditorView
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &legacy) != nil || !legacy.Valid ||
		editorField(t, legacy, enabledField).Value != true || editorField(t, legacy, selectionField).Value != nil {
		t.Fatalf("incomplete existing pick could not be opened: %d %s", response.Code, response.Body)
	}
	recoverPick := validConfigSaveRequest(t, legacy)
	delete(recoverPick.Values, enabledField)
	delete(recoverPick.Values, selectionField)
	save(recoverPick, http.StatusUnprocessableEntity, requiredMessage)
	recoverPick.Values[selectionField] = json.RawMessage(`{"ratingKey":"` + pickTestMovieID + `","serverId":"pick-machine","sectionId":"1","type":"movie","guid":"plex://movie/synthetic"}`)
	save(recoverPick, http.StatusOK, "")

	edit := validConfigSaveRequest(t, ReadConfigEditor(root))
	edit.Values["ServerLabel"] = json.RawMessage(`"Edited Plex"`)
	delete(edit.Values, selectionField)
	before := state.metadataRequests.Load()
	save(edit, http.StatusOK, "")
	if state.metadataRequests.Load() != before {
		t.Fatal("an unchanged selection triggered a new Plex lookup")
	}
	clear := validConfigSaveRequest(t, ReadConfigEditor(root))
	clear.Values[selectionField] = json.RawMessage(`null`)
	save(clear, http.StatusUnprocessableEntity, requiredMessage)
	clear.Values[enabledField] = json.RawMessage(`false`)
	save(clear, http.StatusOK, "")
	edit = validConfigSaveRequest(t, ReadConfigEditor(root))
	edit.Values["ServerLabel"] = json.RawMessage(`"Disabled Pick"`)
	save(edit, http.StatusOK, "")
	final := ReadConfigEditor(root)
	if editorField(t, final, enabledField).Value != false || editorField(t, final, selectionField).Value != nil ||
		editorField(t, final, "ServerLabel").Value != "Disabled Pick" {
		t.Fatal("a disabled pick with no title blocked an unrelated edit")
	}
}

func TestPickExactLookupCorroboratesOmissionsOnly(t *testing.T) {
	server, root, cookie, csrf, state := setupPickAPI(t)
	search := func(query string) []pickCandidate {
		t.Helper()
		body, _ := json.Marshal(pickSearchRequest{Query: query})
		response := mutationRequestForTest(server, http.MethodPost, "/api/v1/pick/search", body, cookie, csrf)
		var result pickSearchResponse
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &result) != nil {
			t.Fatalf("search returned %d: %s", response.Code, response.Body)
		}
		return result.Items
	}
	if items := search("Synthetic Movie"); len(items) != 1 || items[0].RatingKey != pickTestMovieID {
		t.Fatalf("title lookup did not find the movie: %+v", items)
	}
	for _, mode := range []int32{1, 3} {
		state.detailMode.Store(mode)
		state.noNumericTitle.Store(true)
		items := search(pickTestMovieID)
		if len(items) != 1 || items[0].RatingKey != pickTestMovieID || items[0].SectionID != "1" ||
			items[0].Guid != "plex://movie/synthetic" || items[0].Critic == nil || *items[0].Critic != 95 {
			t.Fatalf("mode %d lost the exact movie or its ratings: %+v", mode, items)
		}
		if response := requestForTest(server, http.MethodGet, items[0].PosterURL, nil, cookie); response.Code != http.StatusOK {
			t.Fatalf("mode %d lost the bound poster: %d", mode, response.Code)
		}
	}
	state.noNumericTitle.Store(false)
	for _, mode := range []int32{2, 4} {
		state.detailMode.Store(mode)
		items := search("/library/metadata/" + pickTestMovieID)
		if len(items) != 0 {
			t.Fatalf("mode %d accepted conflicting or incomplete provenance: %+v", mode, items)
		}
	}
	state.detailMode.Store(1)
	state.incompleteProof.Store(true)
	incompleteProof := mutationRequestForTest(server, http.MethodPost, "/api/v1/pick/search",
		[]byte(`{"q":"/library/metadata/`+pickTestMovieID+`"}`), cookie, csrf)
	if incompleteProof.Code != http.StatusServiceUnavailable {
		t.Fatalf("incomplete section page was accepted as identity evidence: %d %s", incompleteProof.Code, incompleteProof.Body)
	}
	state.incompleteProof.Store(false)
	items := search("/library/metadata/" + pickTestMovieID)
	if len(items) != 1 {
		t.Fatal("expected one candidate corroborated in its eligible Plex section")
	}
	request := validConfigSaveRequest(t, ReadConfigEditor(root))
	request.Values["PickOfTheWeekEnabled"] = json.RawMessage(`true`)
	request.Values["PickOfTheWeekSelection"], _ = json.Marshal(items[0].pickSelection)
	body, _ := json.Marshal(request)
	response := mutationRequestForTest(server, http.MethodPut, "/api/v1/config", body, cookie, csrf)
	if response.Code != http.StatusOK {
		t.Fatalf("validated candidate could not be saved: %d %s", response.Code, response.Body)
	}
	if state.outOfScopeSearch.Load() {
		t.Fatal("corroboration queried excluded libraries or server-wide results")
	}
}

func TestPickTitleSearchHandlesPlexPagingAndUnavailableLibraries(t *testing.T) {
	server, _, cookie, csrf, state := setupPickAPI(t)
	search := func(query string, wantStatus int) pickSearchResponse {
		t.Helper()
		body, _ := json.Marshal(pickSearchRequest{Query: query})
		response := mutationRequestForTest(server, http.MethodPost, "/api/v1/pick/search", body, cookie, csrf)
		var result pickSearchResponse
		if response.Code != wantStatus || wantStatus == http.StatusOK && json.Unmarshal(response.Body.Bytes(), &result) != nil {
			t.Fatalf("%q returned HTTP %d: %s", query, response.Code, response.Body)
		}
		return result
	}
	for _, mode := range []int32{1, 2} {
		state.titleMode.Store(mode)
		result := search("synthetic saga", http.StatusOK)
		if len(result.Items) != pickSearchLimit || result.Partial || result.Items[0].Title != "Synthetic Saga" {
			t.Fatalf("Plex page mode %d, want a bounded result with exact title first: %+v", mode, result)
		}
	}
	state.titleMode.Store(3)
	if result := search("Synthetic Movie", http.StatusOK); len(result.Items) != 1 || !result.Partial {
		t.Fatalf("healthy movie library was discarded when TV lookup failed: %+v", result)
	}
	if result := search("Missing Movie", http.StatusOK); len(result.Items) != 0 || !result.Partial {
		t.Fatalf("empty healthy response needs a partial status: %+v", result)
	}
	state.titleMode.Store(4)
	search("Synthetic Movie", http.StatusServiceUnavailable)
	if result := search(pickTestMovieID, http.StatusOK); len(result.Items) != 1 || !result.Partial || result.Items[0].RatingKey != pickTestMovieID {
		t.Fatalf("independently verified exact ID was discarded when title lookups failed: %+v", result)
	}
	state.titleMode.Store(5)
	if result := search("Synthetic Movie", http.StatusOK); len(result.Items) != 1 || !result.Partial {
		t.Fatalf("parallel healthy movie lookup did not survive TV timeout: %+v", result)
	}
	if state.outOfScopeSearch.Load() {
		t.Fatal("title lookup queried an excluded library or the server-wide index")
	}
}

func TestPickSectionProofRequiresCompletePage(t *testing.T) {
	size := pickSearchLimit
	for _, test := range []struct {
		name     string
		count    int
		offset   plexPickID
		total    plexPickID
		header   string
		complete bool
	}{
		{name: "short unpaginated", count: size - 1, complete: true},
		{name: "full with confirmed total", count: size, total: plexPickID(strconv.Itoa(size)), header: strconv.Itoa(size), complete: true},
		{name: "full without proof", count: size},
		{name: "too many rows", count: size + 1},
		{name: "reported truncation", count: size - 1, total: plexPickID(strconv.Itoa(size))},
		{name: "conflicting reported totals", count: size, total: plexPickID(strconv.Itoa(size)), header: strconv.Itoa(size + 1)},
		{name: "wrong page offset", count: size - 1, offset: "1"},
	} {
		t.Run(test.name, func(t *testing.T) {
			container := &plexPickContainer{Metadata: make([]plexPickMetadata, test.count), Offset: test.offset, TotalSize: test.total}
			headers := make(http.Header)
			if test.header != "" {
				headers.Set("X-Plex-Container-Total-Size", test.header)
			}
			if got := completePickSectionPage(container, headers); got != test.complete {
				t.Fatalf("complete page = %v, want %v", got, test.complete)
			}
		})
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
