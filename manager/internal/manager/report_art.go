package manager

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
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
	Poster   string         `json:"poster"`
	Reviews  []reportReview `json:"reviews,omitempty"`
}

type reportMediaRef struct{ id, kind, title string }
type reportArtItem struct {
	media reportMedia
	thumb *reportThumbnail
}
type reportThumbnail struct {
	path string
	plex *url.URL
	mu   sync.Mutex
	data []byte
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

func (s *Server) reportArtCurrent(r *http.Request, before *reportSnapshot) bool {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil {
		return false
	}
	if _, ok := s.auth.authenticate(cookie.Value); !ok {
		return false
	}
	now, _ := s.reportArtSnapshot()
	return now != nil && now.Version == before.Version && now.ConfigRevision == before.ConfigRevision && now.UpdatedAt.Equal(before.UpdatedAt)
}

// A browser never gets a generic Plex lookup or an image proxy URL. Only
// keys present in the current, scoped snapshot can enter the metadata batch.
func reportArtRef(snap *reportSnapshot, id string) (reportMediaRef, bool) {
	section, key, ok := strings.Cut(id, ":")
	if !ok || !validPickID(section) || !validPickID(key) {
		return reportMediaRef{}, false
	}
	for _, rows := range [][]reportRow{snap.Rows, snap.Sessions} {
		for _, row := range rows {
			if row.MediaID != id {
				continue
			}
			kind, title := row.Type, row.MediaTitle
			if kind == "episode" {
				kind = "show"
			} else if kind == "movie" && title == "" {
				title = row.Title
			}
			library := snap.Libraries[section]
			if (kind == "movie" || kind == "show") && title != "" && library.MediaType == kind && library.Availability == "active" {
				return reportMediaRef{id, kind, title}, true
			}
		}
	}
	return reportMediaRef{}, false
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
	seen := map[string]bool{}
	for _, id := range req.IDs {
		if ref, ok := reportArtRef(snap, id); ok && !seen[id] {
			refs = append(refs, ref)
			seen[id] = true
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), pickLookupTimeout)
	defer cancel()
	items := cache.lookup(ctx, values, refs, req.Version)
	if !s.reportArtCurrent(r, snap) {
		http.NotFound(w, r)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (c *reportArtWindow) lookup(ctx context.Context, values map[string]any, refs []reportMediaRef, version string) []reportMedia {
	c.mediaMu.Lock()
	defer c.mediaMu.Unlock()
	items := make([]reportMedia, 0, len(refs))
	var missing []reportMediaRef
	for _, ref := range refs {
		if _, ok := c.media[ref]; !ok {
			missing = append(missing, ref)
		}
	}
	if len(missing) > 0 && ctx.Err() == nil {
		client := newLANOnlyHTTPClient()
		defer client.CloseIdleConnections()
		var catalog *pickCatalog
		if runtimePlexToken(values) != "" {
			var err error
			catalog, err = connectPickCatalog(ctx, values, client)
			if err != nil {
				missing = nil
			} else {
				catalog.includeReviews = true
			}
		}
		loaded := make([]reportArtItem, len(missing))
		var workers sync.WaitGroup
		for i := range min(len(missing), pickSearchWorkers) {
			workers.Go(func() {
				for j := i; j < len(missing) && ctx.Err() == nil; j += pickSearchWorkers {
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

func loadReportMedia(ctx context.Context, client *http.Client, values map[string]any, catalog *pickCatalog, ref reportMediaRef) reportArtItem {
	section, key, _ := strings.Cut(ref.id, ":")
	var candidate *pickCandidate
	var base *url.URL
	if catalog != nil {
		if catalog.libraries[section].MediaType != ref.kind {
			return reportArtItem{}
		}
		found, err := catalog.exact(key, section, false)
		if err != nil || found == nil || found.Type != ref.kind || !strings.EqualFold(found.Title, ref.title) {
			return reportArtItem{}
		}
		candidate, base = found, catalog.base
		for _, review := range candidate.reviews {
			text := review.Author + review.Source + review.Text
			if strings.Contains(text, catalog.token) || strings.Contains(text, configMapString(values, "ApiKey")) {
				candidate.reviews = nil
				break
			}
		}
	} else {
		// A direct Plex token is optional. Tautulli exposes provider-tagged
		// ratings and the verified Plex thumb even on Tautulli-only installs.
		taut, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
		if err != nil {
			return reportArtItem{}
		}
		var m struct {
			RatingKey     plexPickID `json:"rating_key"`
			SectionID     plexPickID `json:"section_id"`
			MediaType     string     `json:"media_type"`
			Title         string     `json:"title"`
			Thumb         string     `json:"thumb"`
			Rating        any        `json:"rating"`
			Audience      any        `json:"audience_rating"`
			RatingImage   string     `json:"rating_image"`
			AudienceImage string     `json:"audience_rating_image"`
		}
		if tautulliCommandWithParams(ctx, client, taut, configMapString(values, "ApiKey"), "get_metadata", url.Values{"rating_key": {key}}, &m) != nil ||
			string(m.SectionID) != section || string(m.RatingKey) != key || m.MediaType != ref.kind || !strings.EqualFold(m.Title, ref.title) {
			return reportArtItem{}
		}
		candidate = &pickCandidate{pickSelection: pickSelection{Type: ref.kind}, posterPath: pickPosterPath(key, m.Thumb)}
		number := func(n any) json.Number {
			switch v := n.(type) {
			case json.Number:
				return v
			case string:
				return json.Number(v)
			}
			return ""
		}
		candidate.addRating(m.RatingImage, "critic", number(m.Rating))
		candidate.addRating(m.AudienceImage, "audience", number(m.Audience))
	}
	item := reportArtItem{media: reportMedia{ID: ref.id, Critic: candidate.Critic, Audience: candidate.Audience, IMDb: candidate.IMDb, Reviews: candidate.reviews}}
	if candidate.posterPath != "" {
		item.thumb = &reportThumbnail{path: candidate.posterPath, plex: base}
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
	if avatar {
		allowed := false
		for _, rows := range [][]reportRow{snap.Rows, snap.Sessions} {
			for _, row := range rows {
				if row.UserID == id {
					allowed = true
					break
				}
			}
		}
		if validTautulliUserID(id) && allowed {
			thumb = cache.avatar(ctx, client, values, id)
		}
	} else if ref, ok := reportArtRef(snap, id); ok {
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
	if kind == "" || !s.reportArtCurrent(r, snap) {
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
	if t.plex != nil {
		// Request a small Plex rendition first. Never persist artwork on disk.
		endpoint := integrationEndpoint(t.plex, "photo/:/transcode")
		endpoint.RawQuery = url.Values{"url": {t.path}, "width": {"144"}, "height": {"216"}, "minSize": {"1"}}.Encode()
		token := runtimePlexToken(values)
		body, _ = requestPlexResource(ctx, client, endpoint, token, "image/*")
		if pickImageType(body) == "" {
			body, _ = requestPlexResource(ctx, client, integrationEndpoint(t.plex, t.path), token, "image/*")
		}
	} else {
		base, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
		if err != nil {
			return nil
		}
		endpoint := integrationEndpoint(base, "api/v2")
		width, height := "144", "216"
		if avatar {
			width, height = "80", "80"
		}
		endpoint.RawQuery = url.Values{"cmd": {"pms_image_proxy"}, "img": {t.path}, "width": {width}, "height": {height}, "img_format": {"jpg"}}.Encode()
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
