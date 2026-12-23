package manager

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type plexReportReview struct {
	Author string `json:"author" xml:"author,attr"`
	Source string `json:"source" xml:"source,attr"`
	Text   string `json:"text" xml:"text,attr"`
	Tag    string `json:"tag" xml:"tag,attr"`
}
type reportReview struct {
	Author string `json:"author"`
	Source string `json:"source"`
	Text   string `json:"text"`
}

func reportReviews(raw []plexReportReview) []reportReview {
	var out []reportReview
	for _, r := range raw {
		text := r.Text
		if text == "" {
			text = r.Tag
		}
		if strings.ContainsAny(r.Author+r.Source+text, "<>") {
			continue
		}
		review := reportReview{reportText(r.Author, 100, ""), reportText(r.Source, 100, ""), reportText(text, 500, "")}
		if review.Text != "" && (review.Author != "" || review.Source != "") {
			out = append(out, review)
			if len(out) == 3 {
				break
			}
		}
	}
	return out
}

type reportMedia struct {
	ID       string         `json:"id"`
	Critic   *int           `json:"critic,omitempty"`
	Audience *int           `json:"audience,omitempty"`
	IMDb     *float64       `json:"imdb,omitempty"`
	Rating   *float64       `json:"rating,omitempty"`
	Poster   string         `json:"poster"`
	Reviews  []reportReview `json:"reviews,omitempty"`
}

type reportMediaRef struct{ id, kind, title, movieProof, showKey string }

// A library rebuild can change the numeric key while preserving the movie's
// Plex GUID. Never search on the strength of a title alone or a local ID.
var reportMovieGUID = regexp.MustCompile(`^plex://movie/[A-Za-z0-9_-]{1,128}$`)

func reportMovieProof(guid string) string {
	if !reportMovieGUID.MatchString(guid) {
		return ""
	}
	sum := sha256.Sum256([]byte(guid))
	return string(sum[:])
}

type reportArtItem struct {
	media   reportMedia
	thumb   *reportThumbnail
	retryAt time.Time
}
type reportThumbnail struct {
	path string
	plex *url.URL
	// The alternate image must be independently corroborated by Tautulli.
	ref                     reportMediaRef
	server, guid, alternate string
	mu                      sync.Mutex
	data                    []byte
}

// Keep artwork separate from the persistent snapshot. A reset discards the
// entire generation, including any in-flight requests that finish later.
type reportArtCache struct {
	mu     sync.Mutex
	window *reportArtWindow
}
type reportArtWindow struct {
	revision string
	expires  time.Time
	mediaMu  sync.Mutex
	media    map[reportMediaRef]reportArtItem
	avatarMu sync.Mutex
	avatars  map[string]*reportThumbnail
	imageMu  sync.Mutex
	bytes    int
	slots    chan struct{}
}

func (c *reportArtCache) clear() {
	c.mu.Lock()
	c.window = nil
	c.mu.Unlock()
}

func (c *reportArtCache) current(revision string) *reportArtWindow {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.window == nil || c.window.revision != revision || time.Now().After(c.window.expires) {
		c.window = &reportArtWindow{revision: revision, expires: time.Now().Add(10 * time.Minute), media: make(map[reportMediaRef]reportArtItem), slots: make(chan struct{}, 4)}
	}
	return c.window
}

func (s *Server) reportArtScope(version string) (*reportSnapshot, map[string]any, *reportArtWindow) {
	snapshot, values := s.reportArtSnapshot()
	if snapshot == nil || version == "" || snapshot.Version != version {
		return nil, nil, nil
	}
	return snapshot, values, s.reportArt.current(snapshot.ConfigRevision)
}

// A refresh may advance UpdatedAt without changing history. Sessions aren't
// part of Version, so recheck their references against the current snapshot.
// The cache generation also distinguishes clear + reimport of identical rows.
func (s *Server) reportArtCurrent(r *http.Request, before *reportSnapshot, window *reportArtWindow) *reportSnapshot {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil {
		return nil
	}
	if _, ok := s.auth.authenticate(cookie.Value); !ok {
		return nil
	}
	now, _ := s.reportArtSnapshot()
	if now == nil || now.Version != before.Version || now.ConfigRevision != before.ConfigRevision {
		return nil
	}
	s.reportArt.mu.Lock()
	defer s.reportArt.mu.Unlock()
	if s.reportArt.window != window {
		return nil
	}
	return now
}

func reportAvatarAllowed(snap *reportSnapshot, id string) bool {
	if !validTautulliUserID(id) {
		return false
	}
	for _, rows := range [][]reportRow{snap.Rows, snap.Sessions} {
		for _, row := range rows {
			if row.UserID == id {
				return true
			}
		}
	}
	return false
}

// A browser never gets a generic Plex lookup or an image proxy URL. Only
// keys present in the current, scoped snapshot can enter the metadata batch.
func reportArtRef(snap *reportSnapshot, id string) (reportMediaRef, bool) {
	section, key, ok := strings.Cut(id, ":")
	if !ok || !validPickID(section) || !validPickID(key) {
		return reportMediaRef{}, false
	}
	var result reportMediaRef
	library := snap.Libraries[section]
	for _, rows := range [][]reportRow{snap.Rows, snap.Sessions} {
		for _, row := range rows {
			if row.EpisodeID == id {
				// Keep an episode's lookup distinct from its series and reject
				// historical keys reused for a different title or parent.
				parentSection, show, _ := strings.Cut(row.MediaID, ":")
				if row.Type != "episode" || library.MediaType != "show" || library.Availability != "active" ||
					parentSection != section || !validPickID(show) || show == key || row.EpisodeTitle == "" || row.EpisodeTitle == "Untitled" {
					return reportMediaRef{}, false
				}
				ref := reportMediaRef{id: id, kind: "episode", title: row.EpisodeTitle, showKey: show}
				if result.id != "" && result != ref {
					return reportMediaRef{}, false
				}
				result = ref
				continue
			}
			if row.MediaID != id {
				continue
			}
			kind, title := row.Type, row.MediaTitle
			if kind == "episode" {
				kind = "show"
			} else if kind == "movie" && title == "" {
				title = row.Title
			}
			if (kind != "movie" && kind != "show") || title == "" || library.MediaType != kind || library.Availability != "active" {
				continue
			}
			if result.id == "" {
				result = reportMediaRef{id: id, kind: kind, title: title, movieProof: row.movieProof}
				if kind == "movie" && result.movieProof == "" {
					return result, true
				}
			} else if result.kind != kind || row.movieProof != "" && row.movieProof != result.movieProof {
				// A reused historical key cannot be proven to represent a single movie.
				return reportMediaRef{}, false
			}
		}
	}
	return result, result.id != ""
}

func (s *Server) handleReportMedia(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs     []string `json:"ids"`
		Version string   `json:"version"`
	}
	if decodeJSON(r, &req) != nil || len(req.IDs) > 20 {
		writeAPIError(w, http.StatusBadRequest, "invalid-media", "Select up to 20 report titles.")
		return
	}
	snap, values, cache := s.reportArtScope(req.Version)
	if snap == nil {
		http.NotFound(w, r)
		return
	}
	refs := make([]reportMediaRef, 0, len(req.IDs))
	seen := map[string]reportMediaRef{}
	for _, id := range req.IDs {
		if ref, ok := reportArtRef(snap, id); ok && seen[id].id == "" {
			refs = append(refs, ref)
			seen[id] = ref
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), pickLookupTimeout)
	defer cancel()
	items := cache.lookup(ctx, values, refs, req.Version)
	current := s.reportArtCurrent(r, snap, cache)
	if current == nil {
		http.NotFound(w, r)
		return
	}
	if current != snap {
		keep := items[:0]
		for _, item := range items {
			if ref, ok := reportArtRef(current, item.ID); ok && ref == seen[item.ID] {
				keep = append(keep, item)
			}
		}
		items = keep
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (c *reportArtWindow) lookup(ctx context.Context, values map[string]any, refs []reportMediaRef, version string) []reportMedia {
	c.mediaMu.Lock()
	defer c.mediaMu.Unlock()
	items := make([]reportMedia, 0, len(refs))
	var missing []reportMediaRef
	for _, ref := range refs {
		if item, ok := c.media[ref]; !ok || !item.retryAt.IsZero() && time.Now().After(item.retryAt) {
			delete(c.media, ref)
			missing = append(missing, ref)
		}
	}
	if len(missing) > 0 && ctx.Err() == nil {
		client := newLANOnlyHTTPClient()
		defer client.CloseIdleConnections()
		var catalog *pickCatalog
		if runtimePlexToken(values) != "" {
			connection, stop := context.WithTimeout(ctx, pickSectionTimeout)
			var err error
			catalog, err = connectPickCatalog(connection, values, client)
			stop()
			if err == nil {
				catalog.ctx = ctx
				catalog.includeReviews = true
			} else if !errors.Is(err, errIntegrationConnection) && !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, errPlexNotFound) {
				// Refuse catalog identity, policy or authentication conflicts.
				missing = nil
			}
		}
		loaded := make([]reportArtItem, len(missing))
		// A slow lookup must not block every fourth title behind it.
		jobs := make(chan int, len(missing))
		for i := range missing {
			jobs <- i
		}
		close(jobs)
		var workers sync.WaitGroup
		for range min(len(missing), pickSearchWorkers) {
			workers.Go(func() {
				for j := range jobs {
					if ctx.Err() != nil {
						return
					}
					loaded[j] = loadReportMedia(ctx, client, values, catalog, missing[j])
				}
			})
		}
		workers.Wait()
		if len(c.media)+len(missing) > 128 {
			// Keep the current page even when a long browsing session reaches the cap.
			keep := make(map[reportMediaRef]reportArtItem)
			for _, ref := range refs {
				if item, ok := c.media[ref]; ok {
					keep[ref] = item
				}
			}
			c.media = keep
		}
		for i, item := range loaded {
			if item.media.ID != "" {
				// Deduplicate immediate card requests without pinning a missing
				// poster for ten minutes. An automatic refresh runs every 30s.
				if item.thumb == nil && missing[i].kind != "episode" {
					item.retryAt = time.Now().Add(15 * time.Second)
				}
				c.media[missing[i]] = item
			}
		}
	}
	for _, ref := range refs {
		item, ok := c.media[ref]
		if !ok {
			continue
		}
		if item.thumb != nil {
			item.media.Poster = "/api/v1/reports/poster?" + url.Values{"id": {ref.id}, "version": {version}}.Encode()
		}
		items = append(items, item.media)
	}
	return items
}

// Recover only an absent movie. The bounded, complete section page must
// identify one current key. Never let a truncated search hide an ambiguity.
func recoverReportMovie(catalog *pickCatalog, ref reportMediaRef) (*pickCandidate, bool) {
	section, key, _ := strings.Cut(ref.id, ":")
	if ref.kind != "movie" || ref.movieProof == "" || catalog.libraries[section].MediaType != "movie" {
		return nil, true
	}
	page, err := catalog.searchSection(section, ref.title, true)
	if err != nil {
		return nil, true
	}
	var match *pickCandidate
	for _, m := range page.items() {
		if reportMovieProof(m.Guid) != ref.movieProof {
			continue
		}
		library, ok := plexPickSection(page, m)
		if !ok || library != "" && library != section || match != nil || string(m.RatingKey) == key ||
			m.Type != "movie" || !strings.EqualFold(strings.TrimSpace(m.Title), ref.title) {
			return nil, false
		}
		match = catalog.candidate(m, section)
		if match == nil {
			return nil, false
		}
	}
	if match == nil {
		return nil, true
	}
	// Recheck the candidate before accepting its artwork and attributed reviews.
	current, err := catalog.exact(match.RatingKey, section, false)
	if err != nil || current == nil || current.Guid != match.Guid || current.Type != ref.kind ||
		!strings.EqualFold(current.Title, ref.title) {
		return nil, false
	}
	return current, true
}

// Keep the distinction between unavailable metadata and an explicit identity
// conflict. Only the former may be filled from the other service.
func reportPlexCandidate(ctx context.Context, catalog *pickCatalog, ref reportMediaRef) (*pickCandidate, bool) {
	section, key, _ := strings.Cut(ref.id, ":")
	libraryKind := ref.kind
	params := url.Values{"includeOptionalElements": {"Rating"}}
	if ref.kind == "episode" {
		libraryKind = "show"
	} else {
		params.Set("includeReviews", "1")
	}
	if catalog.libraries[section].MediaType != libraryKind {
		return nil, false
	}
	local := *catalog
	local.ctx = ctx
	container, err := local.readContainer("library/metadata/"+key, params)
	if errors.Is(err, errPlexNotFound) {
		return recoverReportMovie(&local, ref)
	}
	if err != nil {
		return nil, !errors.Is(err, errLANOnlyDestination) && !strings.Contains(err.Error(), "authentication rejected")
	}
	items := container.items()
	if len(items) == 0 {
		if library, ok := plexPickSection(container, plexPickMetadata{}); !ok || library != "" && library != section {
			return nil, false
		}
		return recoverReportMovie(&local, ref)
	}
	if len(items) != 1 {
		return nil, false
	}
	m := items[0]
	library, ok := plexPickSection(container, m)
	if !ok || library != "" && library != section || m.deleted() ||
		string(m.RatingKey) != key || m.Type != ref.kind || !strings.EqualFold(strings.TrimSpace(m.Title), ref.title) {
		return nil, false
	}
	if ref.movieProof != "" && m.Guid != "" && reportMovieProof(m.Guid) != ref.movieProof {
		return nil, false
	}
	if ref.kind == "episode" {
		if m.GrandparentRatingKey != "" && string(m.GrandparentRatingKey) != ref.showKey {
			return nil, false
		}
		if library == "" || m.GrandparentRatingKey == "" {
			return nil, true // Require independent proof in the Tautulli response.
		}
		// A report episode is never a selectable newsletter pick. Return
		// only its provider score, without reviews or an image reference.
		candidate := &pickCandidate{pickSelection: pickSelection{SectionID: section, RatingKey: key, Guid: m.Guid, Type: "episode"}}
		candidate.addProviderRatings(m)
		return candidate, true
	}
	if library == "" || m.Guid == "" {
		match, err := local.matchScopedPick(m, section)
		if err != nil || match == nil {
			return nil, true
		}
		m.Guid = match.Guid
		if m.posterPath(key) == "" {
			m.Thumb = match.posterPath
		}
	}
	if ref.movieProof != "" && reportMovieProof(m.Guid) != ref.movieProof {
		return nil, false
	}
	candidate := local.candidate(m, section)
	return candidate, candidate != nil
}

func loadReportMedia(ctx context.Context, client *http.Client, values map[string]any, catalog *pickCatalog, ref reportMediaRef) reportArtItem {
	var item reportArtItem
	var server, guid string
	lookupRef := ref
	if catalog != nil {
		server = catalog.serverID
		direct, cancel := context.WithTimeout(ctx, pickSectionTimeout)
		candidate, allowed := reportPlexCandidate(direct, catalog, ref)
		cancel()
		if !allowed {
			return item
		}
		if candidate != nil {
			guid = candidate.Guid
			// Continue any provider/image fallback using the verified current key.
			// The browser and report history retain only the historical media ID.
			lookupRef.id = candidate.SectionID + ":" + candidate.RatingKey
			item.media = reportMedia{ID: ref.id, Critic: candidate.Critic, Audience: candidate.Audience, IMDb: candidate.IMDb, Reviews: candidate.reviews}
			for _, review := range item.media.Reviews {
				text := review.Author + review.Source + review.Text
				if strings.Contains(text, catalog.token) || strings.Contains(text, configMapString(values, "ApiKey")) {
					item.media.Reviews = nil
					break
				}
			}
			if candidate.posterPath != "" {
				item.thumb = &reportThumbnail{path: candidate.posterPath, plex: catalog.base, ref: lookupRef, server: server, guid: guid}
			}
		}
	}
	movie := ref.kind == "movie"
	if ref.kind == "episode" && item.media.IMDb != nil {
		return item
	}
	if item.thumb != nil && (movie && item.media.Critic != nil && item.media.Audience != nil || !movie && item.media.IMDb != nil) {
		return item
	}
	fallback := tautulliReportMedia(ctx, client, values, lookupRef, server, guid)
	if item.media.ID == "" {
		return fallback
	}
	if item.thumb == nil {
		item.thumb = fallback.thumb
	} else if fallback.thumb != nil {
		item.thumb.alternate = fallback.thumb.path
	}
	if item.media.Critic == nil {
		item.media.Critic = fallback.media.Critic
	}
	if item.media.Audience == nil {
		item.media.Audience = fallback.media.Audience
	}
	if item.media.IMDb == nil {
		item.media.IMDb = fallback.media.IMDb
	}
	if item.media.Critic == nil && item.media.Audience == nil && item.media.IMDb == nil {
		item.media.Rating = fallback.media.Rating
	}
	return item
}

// get_metadata may expose an unattributed rating, a percentage, or named
// provider scores. A bare number is never evidence of a specific provider.
func reportScore(raw any) json.Number {
	switch v := raw.(type) {
	case json.Number:
		return v
	case string:
		text := strings.TrimSpace(v)
		if pct, ok := strings.CutSuffix(text, "%"); ok {
			n, err := json.Number(strings.TrimSpace(pct)).Float64()
			if err == nil && n >= 0 && n <= 100 {
				return json.Number(strconv.FormatFloat(n/10, 'f', -1, 64))
			}
			return ""
		}
		return json.Number(text)
	}
	return ""
}

func tautulliReportMedia(ctx context.Context, client *http.Client, values map[string]any, ref reportMediaRef, server, guid string) reportArtItem {
	section, key, ok := strings.Cut(ref.id, ":")
	if !ok || !validPickID(section) || !validPickID(key) {
		return reportArtItem{}
	}
	taut, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
	if err != nil {
		return reportArtItem{}
	}
	var m struct {
		RatingKey     plexPickID `json:"rating_key"`
		ShowKey       plexPickID `json:"grandparent_rating_key"`
		SectionID     plexPickID `json:"section_id"`
		ServerID      string     `json:"server_id"`
		Machine       string     `json:"machine_identifier"`
		PMS           string     `json:"pms_identifier"`
		Guid          string     `json:"guid"`
		MediaType     string     `json:"media_type"`
		Title         string     `json:"title"`
		Thumb         string     `json:"thumb"`
		Rating        any        `json:"rating"`
		Audience      any        `json:"audience_rating"`
		RatingImage   string     `json:"rating_image"`
		AudienceImage string     `json:"audience_rating_image"`
	}
	lookup, cancel := context.WithTimeout(ctx, pickSectionTimeout)
	defer cancel()
	apiKey := configMapString(values, "ApiKey")
	if tautulliCommandWithParams(lookup, client, taut, apiKey, "get_metadata", url.Values{"rating_key": {key}}, &m) != nil ||
		string(m.SectionID) != section || string(m.RatingKey) != key || m.MediaType != ref.kind ||
		ref.kind == "episode" && string(m.ShowKey) != ref.showKey ||
		!strings.EqualFold(strings.TrimSpace(m.Title), ref.title) || guid != "" && m.Guid != "" && guid != m.Guid ||
		ref.movieProof != "" && m.Guid != "" && reportMovieProof(m.Guid) != ref.movieProof {
		return reportArtItem{}
	}
	for _, id := range []string{m.ServerID, m.Machine, m.PMS} {
		if id == "" {
			continue
		}
		if server == "" {
			var identity struct {
				Machine string `json:"machine_identifier"`
			}
			if tautulliCommand(lookup, client, taut, apiKey, "get_server_identity", &identity) != nil {
				return reportArtItem{}
			}
			server = identity.Machine
		}
		if !validPickMachine(server) || id != server {
			return reportArtItem{}
		}
	}
	candidate := pickCandidate{pickSelection: pickSelection{Type: ref.kind}}
	score := reportScore(m.Rating)
	addRating := func(image string, value json.Number) {
		switch image {
		case "rottentomatoes://image.rating.ripe", "rottentomatoes://image.rating.rotten":
			candidate.addRating(image, "critic", value)
		case "rottentomatoes://image.rating.upright", "rottentomatoes://image.rating.spilled":
			candidate.addRating(image, "audience", value)
		case "imdb://image.rating":
			candidate.addRating(image, "", value)
		}
	}
	addRating(m.RatingImage, score)
	addRating(m.AudienceImage, reportScore(m.Audience))
	item := reportArtItem{media: reportMedia{ID: ref.id, Critic: candidate.Critic, Audience: candidate.Audience, IMDb: candidate.IMDb}}
	if ref.kind == "episode" {
		return item // Do not expose an episode thumbnail or an unattributed score.
	}
	if m.RatingImage == "" && candidate.Critic == nil && candidate.Audience == nil && candidate.IMDb == nil {
		if n, err := score.Float64(); err == nil && !math.IsNaN(n) && n >= 0 && n <= 10 {
			item.media.Rating = &n
		}
	}
	if path := pickPosterPath(key, m.Thumb); path != "" {
		item.thumb = &reportThumbnail{path: path}
	}
	return item
}

// The image source is a Plex profile URL observed by Tautulli, never a
// browser-supplied address. Only the configured LAN Tautulli endpoint is dialed.
var reportAvatarURL = regexp.MustCompile(`^https://plex\.tv/(users|accounts)/[A-Za-z0-9_-]+/(avatar|thumb)(/[0-9]+)?(\?[cu]=[A-Za-z0-9_-]+)?$`)

func (c *reportArtWindow) avatar(ctx context.Context, client *http.Client, values map[string]any, id string) *reportThumbnail {
	c.avatarMu.Lock()
	defer c.avatarMu.Unlock()
	if c.avatars == nil {
		base, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
		if err != nil {
			return nil
		}
		var users []struct {
			ID       any    `json:"user_id"`
			Thumb    string `json:"thumb"`
			Archived any    `json:"is_archived"`
			Deleted  any    `json:"deleted_user"`
			Active   any    `json:"is_active"`
		}
		if tautulliCommand(ctx, client, base, configMapString(values, "ApiKey"), "get_users", &users) != nil || len(users) > maximumDiscoveryChoices {
			return nil
		}
		c.avatars = make(map[string]*reportThumbnail)
		for _, u := range users {
			uid := discoveryUserID(u.ID)
			if uid == "" {
				continue
			}
			_, duplicate := c.avatars[uid]
			if duplicate || integrationTruthy(u.Archived) || integrationTruthy(u.Deleted) || u.Active != nil && !integrationTruthy(u.Active) || len(u.Thumb) > 300 || !reportAvatarURL.MatchString(u.Thumb) {
				c.avatars[uid] = nil
				continue
			}
			c.avatars[uid] = &reportThumbnail{path: u.Thumb}
		}
	}
	return c.avatars[id]
}

func (s *Server) handleReportAvatar(w http.ResponseWriter, r *http.Request) {
	s.serveReportArt(w, r, true)
}
func (s *Server) handleReportPoster(w http.ResponseWriter, r *http.Request) {
	s.serveReportArt(w, r, false)
}

func (s *Server) serveReportArt(w http.ResponseWriter, r *http.Request, avatar bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	query := r.URL.Query()
	id := query.Get("id")
	snap, values, cache := s.reportArtScope(query.Get("version"))
	if snap == nil {
		http.NotFound(w, r)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), pickLookupTimeout)
	defer cancel()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	var thumb *reportThumbnail
	var ref reportMediaRef
	var ok bool
	if avatar {
		if reportAvatarAllowed(snap, id) {
			thumb = cache.avatar(ctx, client, values, id)
		}
	} else if ref, ok = reportArtRef(snap, id); ok && ref.kind != "episode" {
		cache.mediaMu.Lock()
		item, cached := cache.media[ref]
		cache.mediaMu.Unlock()
		if !cached {
			// A previously authorized poster URL may outlive the short-lived
			// metadata cache. Resolve it again against the active snapshot.
			cache.lookup(ctx, values, []reportMediaRef{ref}, snap.Version)
			cache.mediaMu.Lock()
			item = cache.media[ref]
			cache.mediaMu.Unlock()
		}
		thumb = item.thumb
	}
	if thumb == nil {
		http.NotFound(w, r)
		return
	}
	body := cache.image(ctx, client, values, thumb, avatar)
	kind := pickImageType(body)
	current := s.reportArtCurrent(r, snap, cache)
	allowed := current != nil
	if allowed && current != snap {
		if avatar {
			allowed = reportAvatarAllowed(current, id)
		} else {
			now, found := reportArtRef(current, id)
			allowed = found && now == ref
		}
	}
	if kind == "" || !allowed {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", kind)
	_, _ = w.Write(body)
}

func (c *reportArtWindow) image(ctx context.Context, client *http.Client, values map[string]any, t *reportThumbnail, avatar bool) []byte {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.data) > 0 {
		return t.data
	}
	select {
	case c.slots <- struct{}{}:
		defer func() { <-c.slots }()
	case <-ctx.Done():
		return nil
	}
	var body []byte
	path := t.path
	if t.plex != nil {
		// Request a small Plex rendition first. Never persist artwork on disk.
		endpoint := integrationEndpoint(t.plex, "photo/:/transcode")
		endpoint.RawQuery = url.Values{"url": {t.path}, "width": {"144"}, "height": {"216"}, "minSize": {"1"}}.Encode()
		token := runtimePlexToken(values)
		direct, cancel := context.WithTimeout(ctx, 2*pickSectionTimeout)
		body, _ = requestPlexResource(direct, client, endpoint, token, "image/*")
		if pickImageType(body) == "" {
			body, _ = requestPlexResource(direct, client, integrationEndpoint(t.plex, t.path), token, "image/*")
		}
		cancel()
		if pickImageType(body) == "" {
			path = t.alternate
			if path == "" {
				fallback := tautulliReportMedia(ctx, client, values, t.ref, t.server, t.guid)
				if fallback.thumb == nil {
					return nil
				}
				path = fallback.thumb.path
			}
		}
	}
	if pickImageType(body) == "" {
		base, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
		if err != nil {
			return nil
		}
		endpoint := integrationEndpoint(base, "api/v2")
		width, height := "144", "216"
		if avatar {
			width, height = "80", "80"
		}
		endpoint.RawQuery = url.Values{"cmd": {"pms_image_proxy"}, "img": {path}, "width": {width}, "height": {height}, "img_format": {"jpg"}}.Encode()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
		if err != nil {
			return nil
		}
		req.Header.Set("X-Api-Key", configMapString(values, "ApiKey"))
		req.Header.Set("Accept", "image/*")
		resp, err := client.Do(req)
		if err != nil {
			return nil
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil
		}
		body, _ = readLimitedIntegrationBody(resp.Body)
	}
	if pickImageType(body) == "" {
		return nil
	}
	c.imageMu.Lock()
	if c.bytes+cap(body) <= 4<<20 {
		t.data = body
		c.bytes += cap(body)
	}
	c.imageMu.Unlock()
	return body
}
