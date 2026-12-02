package manager

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

type pickSearchRequest struct {
	Query string `json:"q"`
}

type pickSearchResponse struct {
	Items []pickCandidate `json:"items"`
}

type pickSelectionResponse struct {
	Item *pickCandidate `json:"item"`
}

// Only interpret supported Plex link shapes. Their authority, credentials, and
// query are never forwarded. Outbound paths are generated from verified IDs.
func pickRatingKeyFromURL(query, serverID string, base *url.URL) string {
	link, err := url.Parse(query)
	if err != nil || link.Opaque != "" || link.User != nil {
		return ""
	}
	local := link.Scheme == "" && link.Host == "" || link.Scheme == base.Scheme && strings.EqualFold(link.Host, base.Host)
	web := link.Scheme == "https" && strings.EqualFold(link.Host, "app.plex.tv")
	if !local && !web {
		return ""
	}
	if local && link.Fragment == "" {
		itemPath := link.Path
		if prefix := strings.TrimRight(base.Path, "/"); prefix != "" && strings.HasPrefix(itemPath, prefix+"/") {
			itemPath = strings.TrimPrefix(itemPath, prefix)
		}
		if key := pickMetadataKey(itemPath); key != "" {
			return key
		}
	}
	detail, err := url.Parse(strings.TrimPrefix(link.EscapedFragment(), "!"))
	if err != nil || detail.IsAbs() || detail.Host != "" || detail.User != nil || detail.Fragment != "" ||
		detail.Path != "/server/"+serverID+"/details" {
		return ""
	}
	params, err := url.ParseQuery(detail.RawQuery)
	if err != nil {
		return ""
	}
	keys, ids := params["key"], params["ratingKey"]
	if len(keys) == 1 && len(ids) == 0 {
		return pickMetadataKey(keys[0])
	}
	if len(keys) == 0 && len(ids) == 1 && validPickID(ids[0]) {
		return ids[0]
	}
	return ""
}

func pickMetadataKey(path string) string {
	prefix := "/library/metadata/"
	if id := strings.TrimPrefix(path, prefix); id != path && validPickID(id) {
		return id
	}
	return ""
}

func (catalog *pickCatalog) search(query string) ([]pickCandidate, error) {
	urlLike := strings.Contains(query, "://") || strings.HasPrefix(query, "/")
	ratingKey := query
	if urlLike {
		ratingKey = pickRatingKeyFromURL(query, catalog.serverID, catalog.base)
	}
	exact, err := catalog.exact(ratingKey, true)
	if err != nil {
		return nil, err
	}
	var results []pickCandidate
	if !urlLike && utf8.RuneCountInString(query) <= 160 {
		results, err = catalog.searchTitle(query)
		if err != nil {
			return nil, err
		}
	}
	return rankPickSearchResults(exact, results, query), nil
}

func rankPickSearchResults(exact *pickCandidate, candidates []pickCandidate, query string) []pickCandidate {
	ordered := make([]pickCandidate, 0, pickSearchLimit)
	seen := make(map[string]pickSelection)
	conflicts := make(map[string]bool)
	for _, item := range candidates {
		if previous, exists := seen[item.RatingKey]; exists && previous != item.pickSelection {
			conflicts[item.RatingKey] = true
		}
		seen[item.RatingKey] = item.pickSelection
	}
	if exact != nil {
		ordered = append(ordered, *exact)
		delete(seen, exact.RatingKey)
	}
	query = strings.ToLower(query)
	sort.Slice(candidates, func(i, j int) bool {
		left, right := candidates[i], candidates[j]
		first, second := strings.ToLower(left.Title), strings.ToLower(right.Title)
		if (first == query) != (second == query) {
			return first == query
		}
		if strings.HasPrefix(first, query) != strings.HasPrefix(second, query) {
			return strings.HasPrefix(first, query)
		}
		if first != second {
			return first < second
		}
		if left.Year != right.Year {
			return left.Year < right.Year
		}
		if left.Library != right.Library {
			return left.Library < right.Library
		}
		return left.RatingKey < right.RatingKey
	})
	for _, item := range candidates {
		if _, exists := seen[item.RatingKey]; !exists || conflicts[item.RatingKey] {
			continue
		}
		ordered = append(ordered, item)
		delete(seen, item.RatingKey)
		if len(ordered) == pickSearchLimit {
			break
		}
	}
	return ordered
}

func (candidate *pickCandidate) includePosterURL(revision string) {
	if candidate.posterPath != "" {
		candidate.PosterURL = "/api/v1/pick/poster/" + candidate.RatingKey + "?revision=" + revision + "&selection=" + candidate.posterIdentity(revision)
	}
}

func (candidate *pickCandidate) posterIdentity(revision string) string {
	selection, _ := json.Marshal(candidate.pickSelection)
	digest := sha256.Sum256(append(selection, revision...))
	return hex.EncodeToString(digest[:])
}

func (s *Server) handlePickSearch(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var request pickSearchRequest
	if err := decodeJSON(r, &request); err != nil || len(request.Query) > 4096 ||
		strings.IndexFunc(request.Query, unicode.IsControl) >= 0 {
		writeAPIError(w, http.StatusBadRequest, "invalid-pick-query", "Enter a Plex title, item ID, or item link.")
		return
	}
	query := strings.TrimSpace(request.Query)
	if query == "" {
		writeJSON(w, http.StatusOK, pickSearchResponse{Items: []pickCandidate{}})
		return
	}
	values, raw, exists, state := readConfigDocument(s.options.RuntimeRoot)
	if state != "ready" || !exists {
		writePickUnavailable(w)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), pickLookupTimeout)
	defer cancel()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	catalog, err := connectPickCatalog(ctx, values, client)
	if err != nil {
		writePickUnavailable(w)
		return
	}
	items, err := catalog.search(query)
	revision := configRevision(raw, true)
	if err != nil || !s.pickRevisionCurrent(revision) {
		writePickUnavailable(w)
		return
	}
	for index := range items {
		items[index].includePosterURL(revision)
	}
	writeJSON(w, http.StatusOK, pickSearchResponse{Items: items})
}

func (s *Server) handlePickSelection(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	values, raw, exists, state := readConfigDocument(s.options.RuntimeRoot)
	pick, _ := values[pickConfigKey].(map[string]any)
	saved := pickSelectionFromDisk(pick["Selection"])
	if state != "ready" || !exists || saved == nil {
		writeJSON(w, http.StatusOK, pickSelectionResponse{})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), pickLookupTimeout)
	defer cancel()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	catalog, err := connectPickCatalog(ctx, values, client)
	if err != nil {
		writePickUnavailable(w)
		return
	}
	var candidate *pickCandidate
	if catalog.serverID == saved.ServerID {
		candidate, err = catalog.exact(saved.RatingKey, false)
	}
	revision := configRevision(raw, true)
	if err != nil || !s.pickRevisionCurrent(revision) {
		writePickUnavailable(w)
		return
	}
	if candidate == nil || candidate.pickSelection != *saved {
		writeJSON(w, http.StatusOK, pickSelectionResponse{})
		return
	}
	candidate.includePosterURL(revision)
	writeJSON(w, http.StatusOK, pickSelectionResponse{Item: candidate})
}

func (s *Server) handlePickPoster(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ratingKey := r.PathValue("ratingKey")
	values, raw, exists, state := readConfigDocument(s.options.RuntimeRoot)
	revision := configRevision(raw, exists)
	if state != "ready" || !exists || !validPickID(ratingKey) || r.URL.Query().Get("revision") != revision {
		http.NotFound(w, r)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), pickLookupTimeout)
	defer cancel()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	catalog, err := connectPickCatalog(ctx, values, client)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	candidate, err := catalog.exact(ratingKey, false)
	if err != nil || candidate == nil || candidate.posterPath == "" || r.URL.Query().Get("selection") != candidate.posterIdentity(revision) {
		http.NotFound(w, r)
		return
	}
	body, err := requestPlexResource(ctx, client, integrationEndpoint(catalog.base, candidate.posterPath), catalog.token, "image/jpeg, image/png, image/webp, image/gif")
	kind := http.DetectContentType(body)
	switch kind {
	case "image/jpeg", "image/png", "image/webp", "image/gif":
	default:
		http.NotFound(w, r)
		return
	}
	if err != nil || !s.pickRevisionCurrent(revision) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(body)
}

func (s *Server) pickRevisionCurrent(revision string) bool {
	_, raw, exists, state := readConfigDocument(s.options.RuntimeRoot)
	return state == "ready" && exists && revision == configRevision(raw, true)
}

func writePickUnavailable(w http.ResponseWriter) {
	writeAPIError(w, http.StatusServiceUnavailable, "pick-lookup-unavailable", "Check the saved Plex and Tautulli connections and newsletter libraries, then try again.")
}
