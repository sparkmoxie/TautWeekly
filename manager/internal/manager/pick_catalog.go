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
	"time"
)

const (
	pickLookupTimeout = 12 * time.Second
	pickSearchLimit   = 12
)

type pickCatalog struct {
	ctx       context.Context
	client    *http.Client
	base      *url.URL
	token     string
	serverID  string
	libraries map[string]DiscoveredLibrary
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

type plexPickMetadata struct {
	Key                  plexPickID       `json:"key" xml:"key,attr"`
	RatingKey            plexPickID       `json:"ratingKey" xml:"ratingKey,attr"`
	ParentRatingKey      plexPickID       `json:"parentRatingKey" xml:"parentRatingKey,attr"`
	GrandparentRatingKey plexPickID       `json:"grandparentRatingKey" xml:"grandparentRatingKey,attr"`
	SectionID            plexPickID       `json:"librarySectionID" xml:"librarySectionID,attr"`
	Type                 string           `json:"type" xml:"type,attr"`
	Title                string           `json:"title" xml:"title,attr"`
	Year                 json.Number      `json:"year" xml:"year,attr"`
	DeletedAt            json.Number      `json:"deletedAt" xml:"deletedAt,attr"`
	Guid                 string           `json:"guid" xml:"guid,attr"`
	Thumb                string           `json:"thumb" xml:"thumb,attr"`
	Rating               json.Number      `json:"rating" xml:"rating,attr"`
	AudienceRating       json.Number      `json:"audienceRating" xml:"audienceRating,attr"`
	RatingImage          string           `json:"ratingImage" xml:"ratingImage,attr"`
	AudienceRatingImage  string           `json:"audienceRatingImage" xml:"audienceRatingImage,attr"`
	Ratings              []plexPickRating `json:"Rating" xml:"Rating"`
}

type plexPickContainer struct {
	XMLName   xml.Name           `json:"-" xml:"MediaContainer"`
	Section   plexPickID         `json:"librarySectionID" xml:"librarySectionID,attr"`
	Metadata  []plexPickMetadata `json:"Metadata"`
	Video     []plexPickMetadata `json:"-" xml:"Video"`
	Directory []plexPickMetadata `json:"Directory" xml:"Directory"`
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

func plexPickSection(container, item plexPickID) (string, bool) {
	if container != "" && item != "" && container != item {
		return "", false
	}
	if item != "" {
		return string(item), validPickID(string(item))
	}
	return string(container), validPickID(string(container))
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
		posterPath: pickPosterPath(selection.RatingKey, item.Thumb),
	}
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
	return candidate
}

func (item plexPickMetadata) deleted() bool {
	return item.DeletedAt != "" && item.DeletedAt != "0"
}

func (candidate *pickCandidate) addRating(image, role string, rating json.Number) {
	value, err := rating.Float64()
	if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 10 {
		return
	}
	switch {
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
	container, err := catalog.readContainer("library/metadata/"+ratingKey, url.Values{"includeOptionalElements": {"Rating"}})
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
	sectionID, valid := plexPickSection(container.Section, items[0].SectionID)
	return items[0], sectionID, valid, nil
}

func (catalog *pickCatalog) exact(ratingKey string, resolveShow bool) (*pickCandidate, error) {
	if !validPickID(ratingKey) || len(catalog.libraries) == 0 {
		return nil, nil
	}
	item, sectionID, found, err := catalog.metadata(ratingKey)
	if err != nil || !found {
		return nil, err
	}
	parent := ""
	if library, allowed := catalog.libraries[sectionID]; resolveShow && allowed && library.MediaType == "show" {
		switch item.Type {
		case "season":
			parent = string(item.ParentRatingKey)
		case "episode":
			parent = string(item.GrandparentRatingKey)
		}
	}
	if validPickID(parent) {
		show, showSection, found, err := catalog.metadata(parent)
		if err != nil || !found || showSection != sectionID || show.Type != "show" {
			return nil, err
		}
		return catalog.candidate(show, sectionID), nil
	}
	return catalog.candidate(item, sectionID), nil
}

func (catalog *pickCatalog) searchTitle(query string) ([]pickCandidate, error) {
	sectionIDs := make([]string, 0, len(catalog.libraries))
	for id := range catalog.libraries {
		sectionIDs = append(sectionIDs, id)
	}
	sort.Strings(sectionIDs)
	var candidates []pickCandidate
	for _, id := range sectionIDs {
		typeID := "1"
		if catalog.libraries[id].MediaType == "show" {
			typeID = "2"
		}
		container, err := catalog.readContainer("library/sections/"+id+"/all", url.Values{
			"type": {typeID}, "title": {query}, "limit": {strconv.Itoa(pickSearchLimit)},
			"includeOptionalElements": {"Rating"},
		})
		if err != nil {
			return nil, err
		}
		items := container.items()
		if len(items) > pickSearchLimit {
			return nil, errIntegrationResponse
		}
		for _, item := range items {
			sectionID, valid := plexPickSection(container.Section, item.SectionID)
			if !valid || sectionID != id || !strings.Contains(strings.ToLower(item.Title), strings.ToLower(query)) {
				continue
			}
			if candidate := catalog.candidate(item, sectionID); candidate != nil {
				candidates = append(candidates, *candidate)
			}
		}
	}
	return candidates, nil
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
	candidate, err := catalog.exact(selection.RatingKey, false)
	return err == nil && candidate != nil && candidate.pickSelection == selection
}
