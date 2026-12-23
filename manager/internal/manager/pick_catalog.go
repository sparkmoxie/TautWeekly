package manager

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	pickLookupTimeout  = 12 * time.Second
	pickSectionTimeout = 3 * time.Second
	pickSearchWorkers  = 4
	pickSearchLimit    = 12
)

type pickCatalog struct {
	ctx            context.Context
	client         *http.Client
	base           *url.URL
	token          string
	serverID       string
	libraries      map[string]DiscoveredLibrary
	includeReviews bool
}

type pickCandidate struct {
	pickSelection
	Title      string   `json:"title"`
	Year       int      `json:"year,omitempty"`
	Library    string   `json:"library"`
	PosterURL  string   `json:"posterUrl,omitempty"`
	Critic     *int     `json:"critic,omitempty"`
	Audience   *int     `json:"audience,omitempty"`
	IMDb       *float64 `json:"imdb,omitempty"`
	posterPath string
	reviews    []reportReview
}

type plexPickID string

func (id *plexPickID) UnmarshalJSON(raw []byte) error {
	var text string
	if len(raw) > 0 && raw[0] == '"' {
		if err := json.Unmarshal(raw, &text); err != nil {
			return err
		}
	} else {
		text = string(raw)
	}
	*id = plexPickID(text)
	return nil
}

type plexPickRating struct {
	Image string      `json:"image" xml:"image,attr"`
	Type  string      `json:"type" xml:"type,attr"`
	Value json.Number `json:"value" xml:"value,attr"`
}

type plexPickImage struct {
	Type string `json:"type" xml:"type,attr"`
	URL  string `json:"url" xml:"url,attr"`
}

type plexPickMetadata struct {
	Key                  plexPickID  `json:"key" xml:"key,attr"`
	RatingKey            plexPickID  `json:"ratingKey" xml:"ratingKey,attr"`
	ParentRatingKey      plexPickID  `json:"parentRatingKey" xml:"parentRatingKey,attr"`
	GrandparentRatingKey plexPickID  `json:"grandparentRatingKey" xml:"grandparentRatingKey,attr"`
	SectionID            plexPickID  `json:"librarySectionID" xml:"librarySectionID,attr"`
	SectionKey           string      `json:"librarySectionKey" xml:"librarySectionKey,attr"`
	Type                 string      `json:"type" xml:"type,attr"`
	Title                string      `json:"title" xml:"title,attr"`
	Year                 json.Number `json:"year" xml:"year,attr"`
	DeletedAt            json.Number `json:"deletedAt" xml:"deletedAt,attr"`
	Guid                 string      `json:"guid" xml:"guid,attr"`
	// Plex also emits the exact-case "Guid" list alongside the scalar "guid".
	// Claim its key to prevent Go's case-insensitive lookup from reading the
	// list as the item's stable local identity.
	ProviderGuids       json.RawMessage    `json:"Guid" xml:"-"`
	Thumb               string             `json:"thumb" xml:"thumb,attr"`
	Rating              json.Number        `json:"rating" xml:"rating,attr"`
	AudienceRating      json.Number        `json:"audienceRating" xml:"audienceRating,attr"`
	RatingImage         string             `json:"ratingImage" xml:"ratingImage,attr"`
	AudienceRatingImage string             `json:"audienceRatingImage" xml:"audienceRatingImage,attr"`
	Ratings             []plexPickRating   `json:"Rating" xml:"Rating"`
	Images              []plexPickImage    `json:"Image" xml:"Image"`
	Reviews             []plexReportReview `json:"Review" xml:"Review"`
}

type plexPickContainer struct {
	XMLName    xml.Name           `json:"-" xml:"MediaContainer"`
	Section    plexPickID         `json:"librarySectionID" xml:"librarySectionID,attr"`
	SectionKey string             `json:"librarySectionKey" xml:"librarySectionKey,attr"`
	Offset     plexPickID         `json:"offset" xml:"offset,attr"`
	TotalSize  plexPickID         `json:"totalSize" xml:"totalSize,attr"`
	Metadata   []plexPickMetadata `json:"Metadata"`
	Video      []plexPickMetadata `json:"Video" xml:"Video"`
	Directory  []plexPickMetadata `json:"Directory" xml:"Directory"`
}

func readPlexPickContainer(body []byte) (*plexPickContainer, error) {
	if strings.HasPrefix(strings.TrimSpace(string(body)), "<") {
		var container plexPickContainer
		if err := xml.Unmarshal(body, &container); err == nil {
			return &container, nil
		}
	} else {
		var envelope struct {
			Container *plexPickContainer `json:"MediaContainer"`
		}
		if err := json.Unmarshal(body, &envelope); err == nil && envelope.Container != nil {
			return envelope.Container, nil
		}
	}
	return nil, errIntegrationResponse
}

func (container *plexPickContainer) items() []plexPickMetadata {
	result := make([]plexPickMetadata, 0, len(container.Metadata)+len(container.Video)+len(container.Directory))
	result = append(result, container.Metadata...)
	result = append(result, container.Video...)
	return append(result, container.Directory...)
}

func includedPickLibraries(values map[string]any) (map[string]bool, bool) {
	result := make(map[string]bool)
	if value, present := values["IncludedLibraryIds"]; present {
		switch entries := value.(type) {
		case []string:
			for _, entry := range entries {
				if id := strings.TrimSpace(entry); id != "" {
					result[id] = true
				}
			}
		case []any:
			for _, entry := range entries {
				rawID, valid := configIDListItem(entry)
				if !valid {
					return nil, false
				}
				if id := strings.TrimSpace(rawID); id != "" {
					result[id] = true
				}
			}
		default:
			return nil, false
		}
	}
	return result, true
}

func connectPickCatalog(ctx context.Context, values map[string]any, client *http.Client) (*pickCatalog, error) {
	token := runtimePlexToken(values)
	apiKey := configMapString(values, "ApiKey")
	included, includedValid := includedPickLibraries(values)
	if token == "" || !configValueConfigured(apiKey) || !includedValid {
		return nil, ErrRealCheckNotReady
	}
	tautulliURL, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
	if err != nil {
		return nil, err
	}
	var reportedServer tautulliServerData
	plexURL := configMapString(values, "PlexServerUrl")
	if plexURL == "" {
		if err := tautulliCommand(ctx, client, tautulliURL, apiKey, "get_server_info", &reportedServer); err != nil {
			return nil, err
		}
		plexURL = reportedServer.PMSURL
	}
	base, err := parseLANBaseURL(plexURL)
	if err != nil {
		return nil, err
	}
	identityBody, err := plexRequest(ctx, client, integrationEndpoint(base, "identity"), token)
	if err != nil {
		return nil, err
	}
	serverID, valid := plexMediaContainer(identityBody)
	if !valid || !validPickMachine(serverID) {
		return nil, errIntegrationResponse
	}
	if reported := strings.TrimSpace(reportedServer.PMSIdentifier); reported != "" && reported != serverID {
		return nil, errIntegrationResponse
	}
	libraries, err := discoverTautulliLibrariesForServer(ctx, client, tautulliURL, apiKey, serverID)
	if err != nil {
		return nil, err
	}
	catalog := &pickCatalog{
		ctx: ctx, client: client, base: base, token: token, serverID: serverID,
		libraries: make(map[string]DiscoveredLibrary),
	}
	sections, err := catalog.readContainer("library/sections", nil)
	if err != nil || len(sections.Directory) >= maximumDiscoveryChoices {
		return nil, errIntegrationResponse
	}
	counts := make(map[string]int)
	sectionTypes := make(map[string]string)
	for _, section := range sections.Directory {
		id := string(section.Key)
		if !validPickID(id) {
			continue
		}
		counts[id]++
		sectionTypes[id] = section.Type
	}
	for _, library := range libraries {
		if len(included) > 0 && !included[library.ID] {
			continue
		}
		if library.Availability == "active" && counts[library.ID] == 1 && library.MediaType == sectionTypes[library.ID] {
			catalog.libraries[library.ID] = library
		}
	}
	return catalog, nil
}

func (catalog *pickCatalog) readContainer(path string, params url.Values) (*plexPickContainer, error) {
	endpoint := integrationEndpoint(catalog.base, path)
	endpoint.RawQuery = params.Encode()
	body, err := plexRequest(catalog.ctx, catalog.client, endpoint, catalog.token)
	if err != nil {
		return nil, err
	}
	return readPlexPickContainer(body)
}

func plexPickSection(container *plexPickContainer, item plexPickMetadata) (string, bool) {
	const prefix = "/library/sections/"
	containerKey, itemKey := container.SectionKey, item.SectionKey
	keyIDs := []string{containerKey, itemKey}
	for index, key := range keyIDs {
		if key != "" {
			if !strings.HasPrefix(key, prefix) {
				return "", false
			}
			keyIDs[index] = strings.TrimPrefix(key, prefix)
			if !validPickID(keyIDs[index]) {
				return "", false
			}
		}
	}
	var result string
	for _, id := range []string{string(container.Section), string(item.SectionID), keyIDs[0], keyIDs[1]} {
		if id == "" {
			continue
		}
		if !validPickID(id) || result != "" && result != id {
			return "", false
		}
		result = id
	}
	return result, true
}

func (catalog *pickCatalog) candidate(item plexPickMetadata, sectionID string) *pickCandidate {
	library, allowed := catalog.libraries[sectionID]
	if !allowed || library.MediaType != item.Type || item.deleted() {
		return nil
	}
	selection := pickSelection{
		RatingKey: string(item.RatingKey), ServerID: catalog.serverID, SectionID: sectionID,
		Type: item.Type, Guid: item.Guid,
	}
	title := sanitizeEvidence(item.Title, 240)
	if !selection.valid() || title == "" {
		return nil
	}
	year, _ := item.Year.Int64()
	if year < 1 || year > 9999 {
		year = 0
	}
	candidate := &pickCandidate{
		pickSelection: selection, Title: title, Year: int(year), Library: library.Name,
		posterPath: item.posterPath(selection.RatingKey),
	}
	if catalog.includeReviews {
		candidate.reviews = reportReviews(item.Reviews)
	}
	candidate.addProviderRatings(item)
	return candidate
}

func (candidate *pickCandidate) addProviderRatings(item plexPickMetadata) {
	candidate.addRating(item.RatingImage, "critic", item.Rating)
	candidate.addRating(item.AudienceRatingImage, "audience", item.AudienceRating)
	for _, rating := range item.Ratings {
		role := rating.Type
		switch {
		case strings.HasSuffix(rating.Image, ".ripe"), strings.HasSuffix(rating.Image, ".rotten"):
			role = "critic"
		case strings.HasSuffix(rating.Image, ".upright"), strings.HasSuffix(rating.Image, ".spilled"):
			role = "audience"
		}
		candidate.addRating(rating.Image, role, rating.Value)
	}
}

func (item plexPickMetadata) deleted() bool {
	return item.DeletedAt != "" && item.DeletedAt != "0"
}

func (item plexPickMetadata) posterPath(ratingKey string) string {
	if thumb := pickPosterPath(ratingKey, item.Thumb); thumb != "" {
		return thumb
	}
	for _, image := range item.Images {
		if image.Type == "coverPoster" {
			if poster := pickPosterPath(ratingKey, image.URL); poster != "" {
				return poster
			}
		}
	}
	return ""
}

func (candidate *pickCandidate) addRating(image, role string, rating json.Number) {
	value, err := rating.Float64()
	if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 10 {
		return
	}
	switch {
	case candidate.Type == "episode" && candidate.IMDb == nil && image == "imdb://image.rating":
		candidate.IMDb = &value
	case candidate.Type == "show" && candidate.IMDb == nil && strings.HasPrefix(image, "imdb://image.rating"):
		candidate.IMDb = &value
	case candidate.Type == "movie" && strings.HasPrefix(image, "rottentomatoes://image.rating."):
		percent := int(math.Round(value * 10))
		switch {
		case role == "critic" && candidate.Critic == nil:
			candidate.Critic = &percent
		case role == "audience" && candidate.Audience == nil:
			candidate.Audience = &percent
		}
	}
}

func pickPosterPath(ratingKey, thumb string) string {
	prefix := "/library/metadata/" + ratingKey + "/thumb"
	if thumb == prefix || strings.HasPrefix(thumb, prefix+"/") && validPickID(strings.TrimPrefix(thumb, prefix+"/")) {
		return thumb
	}
	return ""
}

func (catalog *pickCatalog) metadata(ratingKey string) (plexPickMetadata, string, bool, error) {
	params := url.Values{"includeOptionalElements": {"Rating"}}
	if catalog.includeReviews {
		params.Set("includeReviews", "1")
	}
	container, err := catalog.readContainer("library/metadata/"+ratingKey, params)
	if errors.Is(err, errPlexNotFound) {
		return plexPickMetadata{}, "", false, nil
	}
	if err != nil {
		return plexPickMetadata{}, "", false, err
	}
	items := container.items()
	if len(items) != 1 || string(items[0].RatingKey) != ratingKey || items[0].deleted() {
		return plexPickMetadata{}, "", false, nil
	}
	sectionID, valid := plexPickSection(container, items[0])
	return items[0], sectionID, valid, nil
}

func (catalog *pickCatalog) exact(ratingKey, expectedSection string, resolveShow bool) (*pickCandidate, error) {
	if !validPickID(ratingKey) || len(catalog.libraries) == 0 {
		return nil, nil
	}
	item, sectionID, found, err := catalog.metadata(ratingKey)
	if err != nil || !found || expectedSection != "" && sectionID != "" && expectedSection != sectionID {
		return nil, err
	}
	if resolveShow && catalog.libraries[sectionID].MediaType == "show" {
		var parent string
		switch item.Type {
		case "season":
			parent = string(item.ParentRatingKey)
		case "episode":
			parent = string(item.GrandparentRatingKey)
		}
		if validPickID(parent) {
			show, err := catalog.exact(parent, sectionID, false)
			if err != nil || show == nil || show.Type != "show" {
				return nil, err
			}
			return show, nil
		}
	}
	if sectionID != "" && catalog.libraries[sectionID].MediaType != item.Type {
		return nil, nil
	}
	if sectionID == "" || item.Guid == "" {
		scopedSection := sectionID
		if expectedSection != "" {
			scopedSection = expectedSection
		}
		match, err := catalog.matchScopedPick(item, scopedSection)
		if err != nil || match == nil {
			return nil, err
		}
		sectionID, item.Guid = match.SectionID, match.Guid
		if item.posterPath(ratingKey) == "" {
			item.Thumb = match.posterPath
		}
	}
	return catalog.candidate(item, sectionID), nil
}

func (catalog *pickCatalog) sortedSectionIDs() []string {
	sectionIDs := make([]string, 0, len(catalog.libraries))
	for id := range catalog.libraries {
		sectionIDs = append(sectionIDs, id)
	}
	sort.Strings(sectionIDs)
	return sectionIDs
}

func (catalog *pickCatalog) searchSection(id, query string, requireComplete bool) (*plexPickContainer, error) {
	typeID := "1"
	if catalog.libraries[id].MediaType == "show" {
		typeID = "2"
	}
	params := url.Values{
		"type": {typeID}, "title": {query},
		"includeOptionalElements": {"Rating"},
	}
	if !requireComplete {
		params.Set("limit", strconv.Itoa(pickSearchLimit))
	}
	endpoint := integrationEndpoint(catalog.base, "library/sections/"+id+"/all")
	endpoint.RawQuery = params.Encode()
	ctx, cancel := context.WithTimeout(catalog.ctx, pickSectionTimeout)
	defer cancel()
	body, headers, err := requestPlexPage(ctx, catalog.client, endpoint, catalog.token, "application/json, application/xml;q=0.9", pickSearchLimit)
	if err != nil {
		return nil, err
	}
	container, err := readPlexPickContainer(body)
	if err != nil {
		return nil, err
	}
	sectionID, valid := plexPickSection(container, plexPickMetadata{})
	if !valid || sectionID != "" && sectionID != id {
		return nil, errIntegrationResponse
	}
	if requireComplete && !completePickSectionPage(container, headers) {
		return nil, errIntegrationResponse
	}
	return container, nil
}

// A truncated page can still show interactive candidates. It cannot prove
// that a rating key with incomplete detail metadata had a unique scoped match.
func completePickSectionPage(container *plexPickContainer, headers http.Header) bool {
	count := len(container.Metadata) + len(container.Video) + len(container.Directory)
	if count > pickSearchLimit {
		return false
	}
	offset, valid := consistentPickPageValue(container.Offset, headers.Values("X-Plex-Container-Start"))
	if !valid || offset > 0 {
		return false
	}
	total, valid := consistentPickPageValue(container.TotalSize, headers.Values("X-Plex-Container-Total-Size"))
	return valid && (total == count || total == -1 && count < pickSearchLimit)
}

func consistentPickPageValue(bodyValue plexPickID, headerValues []string) (int, bool) {
	value := -1
	values := headerValues
	if bodyValue != "" {
		values = append([]string{string(bodyValue)}, headerValues...)
	}
	for _, raw := range values {
		number, err := strconv.Atoi(raw)
		if err != nil || number < 0 || value != -1 && value != number {
			return 0, false
		}
		value = number
	}
	return value, true
}

// Some PMS item responses lack their library or stable GUID. Corroborate
// omissions only against a live, bounded query of an eligible section.
func (catalog *pickCatalog) matchScopedPick(item plexPickMetadata, expectedSection string) (*pickCandidate, error) {
	query := strings.TrimSpace(item.Title)
	if item.Type != "movie" && item.Type != "show" || query == "" || len(query) > 640 {
		return nil, nil
	}
	var match *pickCandidate
	for _, id := range catalog.sortedSectionIDs() {
		if expectedSection != "" && expectedSection != id || catalog.libraries[id].MediaType != item.Type {
			continue
		}
		container, err := catalog.searchSection(id, query, true)
		if err != nil {
			return nil, err
		}
		for _, row := range container.items() {
			if row.RatingKey != item.RatingKey {
				continue
			}
			section, valid := plexPickSection(container, row)
			if !valid || section != "" && section != id || match != nil ||
				!strings.EqualFold(strings.TrimSpace(row.Title), query) ||
				item.Guid != "" && item.Guid != row.Guid {
				return nil, nil
			}
			match = catalog.candidate(row, id)
			if match == nil {
				return nil, nil
			}
		}
	}
	return match, nil
}

func (catalog *pickCatalog) searchTitleSection(id, query string) ([]pickCandidate, error) {
	container, err := catalog.searchSection(id, query, false)
	if err != nil {
		return nil, err
	}
	var candidates []pickCandidate
	folded := strings.ToLower(query)
	for _, item := range container.items() {
		sectionID, valid := plexPickSection(container, item)
		if !valid || sectionID != "" && sectionID != id || !strings.Contains(strings.ToLower(item.Title), folded) {
			continue
		}
		if candidate := catalog.candidate(item, id); candidate != nil {
			candidates = append(candidates, *candidate)
		}
	}
	return rankPickSearchResults(nil, candidates, query), nil
}

func (catalog *pickCatalog) searchTitle(query string) ([]pickCandidate, bool, error) {
	type sectionResult struct {
		candidates []pickCandidate
		answered   bool
		err        error
	}
	sectionIDs := catalog.sortedSectionIDs()
	results := make([]sectionResult, len(sectionIDs))
	workers := min(pickSearchWorkers, len(sectionIDs))
	var group sync.WaitGroup
	for worker := range workers {
		group.Go(func() {
			for index := worker; index < len(sectionIDs) && catalog.ctx.Err() == nil; index += workers {
				candidates, err := catalog.searchTitleSection(sectionIDs[index], query)
				results[index] = sectionResult{candidates: candidates, answered: err == nil, err: err}
			}
		})
	}
	group.Wait()

	var candidates []pickCandidate
	answered := 0
	var failure error
	for _, result := range results {
		if result.answered {
			answered++
			candidates = append(candidates, result.candidates...)
		} else if failure == nil {
			failure = result.err
			if failure == nil {
				failure = catalog.ctx.Err()
			}
		}
	}
	if answered == 0 && failure != nil {
		return nil, false, failure
	}
	return candidates, answered != len(sectionIDs), nil
}

func verifyPickConfigSelection(ctx context.Context, values map[string]any, selection pickSelection) bool {
	ctx, cancel := context.WithTimeout(ctx, pickLookupTimeout)
	defer cancel()
	client := newLANOnlyHTTPClient()
	defer client.CloseIdleConnections()
	catalog, err := connectPickCatalog(ctx, values, client)
	if err != nil || catalog.serverID != selection.ServerID {
		return false
	}
	candidate, err := catalog.exact(selection.RatingKey, selection.SectionID, false)
	return err == nil && candidate != nil && candidate.pickSelection == selection
}
