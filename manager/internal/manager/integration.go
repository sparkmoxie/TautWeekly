package manager

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const maximumIntegrationResponseBytes = 2 << 20
const maximumDiscoveryChoices = 2000

var (
	ErrRealCheckConfirmation = errors.New("real network check was not confirmed")
	ErrRealCheckNotReady     = errors.New("configuration is not ready for verification")
	errLANOnlyDestination    = errors.New("destination is outside the private LAN boundary")
	errIntegrationConnection = errors.New("connection failed or timed out")
	errIntegrationResponse   = errors.New("service returned an invalid response")
	errPlexNotFound          = errors.New("unexpected HTTP status: 404")
)

type RealIntegrationCheckRequest struct {
	ExpectedRevision   string `json:"expectedRevision"`
	ConfirmRealNetwork bool   `json:"confirmRealNetwork"`
}

type TautulliDiscoveryRequest struct {
	ExpectedRevision   string `json:"expectedRevision"`
	ConfirmRealNetwork bool   `json:"confirmRealNetwork"`
}

type DiscoveredLibrary struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	MediaType    string `json:"mediaType"`
	ItemCount    string `json:"itemCount,omitempty"`
	Availability string `json:"availability,omitempty"`
}

type DiscoveredUser struct {
	ID                   string `json:"id"`
	Name                 string `json:"name"`
	Eligibility          string `json:"eligibility"`
	NeedsDeliveryAddress bool   `json:"needsDeliveryAddress,omitempty"`
	Role                 string `json:"role,omitempty"`
	LegacyRuleExcluded   bool   `json:"legacyRuleExcluded,omitempty"`
	Archived             bool   `json:"archived,omitempty"`
	Deleted              bool   `json:"deleted,omitempty"`
}

type TautulliDiscoveryResult struct {
	PrimaryRecipientCount  *int                `json:"primaryRecipientCount,omitempty"`
	Mode                   string              `json:"mode"`
	NetworkBoundary        string              `json:"networkBoundary"`
	CompletedAtUTC         string              `json:"completedAtUtc"`
	ConfigRevision         string              `json:"configRevision"`
	Libraries              []DiscoveredLibrary `json:"libraries"`
	Users                  []DiscoveredUser    `json:"users"`
	SuggestedPreviewUserID string              `json:"suggestedPreviewUserId,omitempty"`
	LegacyRuleCount        int                 `json:"legacyRuleCount,omitempty"`
	MatchedLegacyRuleCount int                 `json:"matchedLegacyRuleCount,omitempty"`
	Retained               bool                `json:"retained,omitempty"`
}

type tautulliDiscoveryError struct {
	stage string
	err   error
}

func (e *tautulliDiscoveryError) Error() string {
	return "Tautulli " + e.stage + " discovery failed"
}

func (e *tautulliDiscoveryError) Unwrap() error {
	return e.err
}

func wrapTautulliDiscoveryError(stage string, err error) error {
	if err == nil {
		return nil
	}
	return &tautulliDiscoveryError{stage: stage, err: err}
}

func tautulliDiscoveryFailureStage(err error) string {
	var discoveryErr *tautulliDiscoveryError
	if errors.As(err, &discoveryErr) {
		switch discoveryErr.stage {
		case "libraries", "users":
			return discoveryErr.stage
		}
	}
	return "connection"
}

type IntegrationCheckStep struct {
	Service string `json:"service"`
	State   string `json:"state"`
	Summary string `json:"summary"`
}

type IntegrationCheckResult struct {
	Mode            string                 `json:"mode"`
	NetworkBoundary string                 `json:"networkBoundary"`
	Overall         string                 `json:"overall"`
	StartedAtUTC    string                 `json:"startedAtUtc"`
	CompletedAtUTC  string                 `json:"completedAtUtc"`
	ConfigRevision  string                 `json:"configRevision"`
	Steps           []IntegrationCheckStep `json:"steps"`
}

type tautulliServerData struct {
	PMSURL        string `json:"pms_url"`
	PMSIdentifier string `json:"pms_identifier"`
}

type tautulliEnvelope struct {
	Response struct {
		Result  string          `json:"result"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	} `json:"response"`
}

type tautulliUsersTable struct {
	Data []map[string]any `json:"data"`
}

type tautulliLibrariesTable struct {
	Data            []map[string]any `json:"data"`
	RecordsTotal    json.Number      `json:"recordsTotal"`
	RecordsFiltered json.Number      `json:"recordsFiltered"`
}

func RunRealIntegrationCheck(ctx context.Context, root string, request RealIntegrationCheckRequest, now func() time.Time) (IntegrationCheckResult, error) {
	if !request.ConfirmRealNetwork {
		return IntegrationCheckResult{}, ErrRealCheckConfirmation
	}
	values, raw, exists, state := readConfigDocument(root)
	if state != "ready" || !exists || len(existingConfigIssues(values)) > 0 {
		return IntegrationCheckResult{}, ErrRealCheckNotReady
	}
	revision := configRevision(raw, true)
	if request.ExpectedRevision == "" || request.ExpectedRevision != revision {
		return IntegrationCheckResult{}, ErrConfigConflict
	}
	if now == nil {
		now = time.Now
	}
	started := now().UTC()
	checkContext, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()

	client := newLANOnlyHTTPClient()
	tautulliStep, serverData := verifyTautulli(checkContext, client, values)
	plexStep := verifyPlex(checkContext, client, values, serverData)
	steps := []IntegrationCheckStep{tautulliStep, plexStep}
	overall := integrationCheckOverall(steps)
	return IntegrationCheckResult{
		Mode:            "real-lan",
		NetworkBoundary: "private-and-loopback-only",
		Overall:         overall,
		StartedAtUTC:    started.Format(time.RFC3339),
		CompletedAtUTC:  now().UTC().Format(time.RFC3339),
		ConfigRevision:  revision,
		Steps:           steps,
	}, nil
}

func integrationCheckOverall(steps []IntegrationCheckStep) string {
	overall := "passed"
	for _, step := range steps {
		if step.State == "failed" {
			return "failed"
		}
		if step.State == "passed" || step.Service == "plex" && step.State == "skipped" {
			continue
		}
		overall = "warning"
	}
	return overall
}

// DiscoverTautulliChoices performs one explicit, non-persistent LAN lookup for
// the authenticated setup UI. It intentionally omits email addresses and never
// returns the API key, service URL, or raw Tautulli response.
func DiscoverTautulliChoices(ctx context.Context, root string, request TautulliDiscoveryRequest, now func() time.Time) (TautulliDiscoveryResult, error) {
	if !request.ConfirmRealNetwork {
		return TautulliDiscoveryResult{}, ErrRealCheckConfirmation
	}
	values, raw, exists, state := readConfigDocument(root)
	if state != "ready" || !exists || len(existingConfigIssues(values)) > 0 {
		return TautulliDiscoveryResult{}, ErrRealCheckNotReady
	}
	revision := configRevision(raw, true)
	if request.ExpectedRevision == "" || request.ExpectedRevision != revision {
		return TautulliDiscoveryResult{}, ErrConfigConflict
	}
	base, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
	if err != nil {
		return TautulliDiscoveryResult{}, err
	}
	if now == nil {
		now = time.Now
	}
	checkContext, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	client := newLANOnlyHTTPClient()
	apiKey := configMapString(values, "ApiKey")

	libraries, libraryErr := discoverTautulliLibraries(checkContext, client, base, apiKey)
	if libraryErr != nil {
		return TautulliDiscoveryResult{}, wrapTautulliDiscoveryError("libraries", libraryErr)
	}
	var rawNames []map[string]any
	nameErr := tautulliCommandWithParams(checkContext, client, base, apiKey, "get_user_names", url.Values{"include_archived": {"1"}}, &rawNames)
	var rawUsers []map[string]any
	detailErr := tautulliCommand(checkContext, client, base, apiKey, "get_users", &rawUsers)
	legacyRules := normalizedLegacyExclusionRules(values["ExcludedEmails"])
	emailOverrides := normalizedDiscoveryUserEmailOverrides(values["UserEmailOverrides"])
	users, matchedLegacyRules := normalizeDiscoveredUsers(rawNames, rawUsers, legacyRules, emailOverrides)
	var primaryRecipientCount *int
	if detailErr == nil {
		// Names and details are sequential snapshots. Keep the count aligned with
		// the conservative joined choice policy if archival changes between them.
		unavailableIDs := make(map[string]bool)
		for _, user := range users {
			if user.Archived || user.Deleted || user.Eligibility == "archived" || user.Eligibility == "deleted" {
				unavailableIDs[user.ID] = true
			}
		}
		countRoster := make([]map[string]any, 0, len(rawUsers))
		for _, user := range rawUsers {
			if unavailableIDs[discoveryUserID(user["user_id"])] {
				copy := make(map[string]any, len(user)+1)
				for key, value := range user {
					copy[key] = value
				}
				copy["is_archived"] = true
				countRoster = append(countRoster, copy)
			} else {
				countRoster = append(countRoster, user)
			}
		}
		primaryRecipientCount = countDiscoveredPrimaryRecipients(countRoster, values)
		// Names absent from the detailed roster make the aggregate incomplete.
		detailedIDs := make(map[string]bool)
		for _, user := range rawUsers {
			detailedIDs[discoveryUserID(user["user_id"])] = true
		}
		for _, user := range rawNames {
			if id := discoveryUserID(user["user_id"]); id != "" && !detailedIDs[id] {
				primaryRecipientCount = nil
			}
		}
	}
	// A successful roster containing only Local is valid but has no recipients.
	hasReservedRosterEntry := nameErr == nil && hasReservedDiscoveredUser(rawNames) || detailErr == nil && hasReservedDiscoveredUser(rawUsers)
	var tableErr error
	if nameErr != nil || detailErr != nil || len(users) == 0 || matchedLegacyRules < len(legacyRules) {
		// Table fallback may be bounded or supply missing policy evidence.
		primaryRecipientCount = nil
		var table tautulliUsersTable
		tableErr = tautulliCommandWithParams(checkContext, client, base, apiKey, "get_users_table", discoveryTableParams(), &table)
		if tableErr == nil {
			hasReservedRosterEntry = hasReservedRosterEntry || hasReservedDiscoveredUser(table.Data)
			rawUsers = mergeDiscoveredUserDetails(rawUsers, table.Data)
			users, matchedLegacyRules = normalizeDiscoveredUsers(rawNames, rawUsers, legacyRules, emailOverrides)
		}
	}
	if len(users) == 0 && !hasReservedRosterEntry {
		cause := nameErr
		if cause == nil {
			cause = detailErr
		}
		if cause == nil {
			cause = tableErr
		}
		if cause == nil {
			cause = errIntegrationResponse
		}
		return TautulliDiscoveryResult{}, wrapTautulliDiscoveryError("users", cause)
	}
	return TautulliDiscoveryResult{
		PrimaryRecipientCount:  primaryRecipientCount,
		Mode:                   "real-lan-discovery",
		NetworkBoundary:        "private-and-loopback-only",
		CompletedAtUTC:         now().UTC().Format(time.RFC3339),
		ConfigRevision:         revision,
		Libraries:              libraries,
		Users:                  users,
		SuggestedPreviewUserID: suggestedPreviewUserID(users),
		LegacyRuleCount:        len(legacyRules),
		MatchedLegacyRuleCount: matchedLegacyRules,
	}, nil
}

func discoveryTableParams() url.Values {
	return url.Values{
		"start":            {"0"},
		"length":           {strconv.Itoa(maximumDiscoveryChoices)},
		"include_archived": {"1"},
		"include_deleted":  {"1"},
	}
}

// The live list supplies the display identity. The DB names list omits deleted
// rows, so a single non-deleted name can mask a deleted current library. Use
// the complete table for archive-aware servers and repeated legacy names.
func discoverTautulliLibraries(ctx context.Context, client *http.Client, base *url.URL, apiKey string) ([]DiscoveredLibrary, error) {
	return discoverTautulliLibrariesForServer(ctx, client, base, apiKey, "")
}

func discoverTautulliLibrariesForServer(ctx context.Context, client *http.Client, base *url.URL, apiKey, expectedMachine string) ([]DiscoveredLibrary, error) {
	return discoverScopedLibraries(ctx, client, base, apiKey, expectedMachine, false)
}

// Music is report-only. Keep newsletter discovery and the pick catalog limited
// to their supported movie and show sections.
func discoverScopedLibraries(ctx context.Context, client *http.Client, base *url.URL, apiKey, expectedMachine string, includeMusic bool) ([]DiscoveredLibrary, error) {
	var live, names []map[string]any
	liveErr := tautulliCommand(ctx, client, base, apiKey, "get_libraries", &live)
	namesErr := tautulliCommandWithParams(ctx, client, base, apiKey, "get_library_names", url.Values{"include_archived": {"1"}}, &names)
	if expectedMachine != "" && (liveErr != nil || len(live) == 0) {
		return nil, errIntegrationResponse
	}
	if liveErr != nil {
		live = nil
	}
	if namesErr != nil {
		names = nil
	}
	if len(live) >= maximumDiscoveryChoices || len(names) >= maximumDiscoveryChoices {
		return nil, errIntegrationResponse
	}
	liveByID, namesByID := groupLibraryRows(live), groupLibraryRows(names)
	fallback := liveErr != nil || len(live) == 0 || namesErr != nil
	modern := hasLibraryArchiveField(names)
	needTable := modern || fallback
	for id, rows := range namesByID {
		if len(rows) > 1 && len(liveByID[id]) == 1 {
			needTable = true
		}
	}

	var detailsByID map[string][]map[string]any
	var identity struct {
		Machine string `json:"machine_identifier"`
	}
	if needTable {
		var table tautulliLibrariesTable
		params := discoveryTableParams()
		params.Set("length", "-1")
		err := tautulliCommandWithParams(ctx, client, base, apiKey, "get_libraries_table", params, &table)
		modern = modern || hasLibraryArchiveField(table.Data)
		if err == nil && !table.complete(modern) {
			err = errIntegrationResponse
		}
		if err != nil && (modern || fallback) {
			return nil, err
		}
		if err == nil {
			detailsByID = groupLibraryRows(table.Data)
		}
	}
	if expectedMachine != "" || detailsByID != nil && len(live) != 0 {
		// Missing identity leaves affected rows unavailable. Never expose it
		// in the discovery result or the retained Manager cache.
		if err := tautulliCommand(ctx, client, base, apiKey, "get_server_identity", &identity); err != nil {
			identity.Machine = ""
		}
		if expectedMachine != "" && strings.TrimSpace(identity.Machine) != expectedMachine {
			return nil, errIntegrationResponse
		}
	}

	joined := make([]map[string]any, 0, len(liveByID))
	for id, rows := range liveByID {
		// Duplicate live entries leave no unique Plex library for this ID.
		for _, row := range rows {
			var policy map[string]any
			if len(rows) == 1 {
				if modern || fallback || len(namesByID[id]) > 1 {
					policy = currentLibraryPolicy(row, namesByID[id], detailsByID[id], modern, namesErr == nil, identity.Machine)
				} else if len(namesByID[id]) == 1 && sameLibraryType(row, namesByID[id][0]) {
					policy = namesByID[id][0]
				}
			}
			row["availability_unknown"] = policy == nil
			for _, key := range []string{"deleted_section", "is_archived"} {
				if flag, exists := policy[key]; exists {
					row[key] = flag
				}
			}
			joined = append(joined, row)
		}
	}
	// Preserve table-only legacy choices when Plex is unreachable, but never
	// infer a current library from duplicate database rows without a live match.
	dbByID := namesByID
	if detailsByID != nil {
		dbByID = detailsByID
	}
	for id, rows := range dbByID {
		if len(liveByID[id]) != 0 {
			continue
		}
		for _, row := range rows {
			dbOnlyActive := integrationTruthy(row["is_active"]) && !integrationTruthy(row["is_archived"]) && !integrationTruthy(row["deleted_section"])
			row["availability_unknown"] = len(rows) > 1 || dbOnlyActive && (modern || len(live) > 0)
			joined = append(joined, row)
		}
	}
	choices := normalizeScopedLibraries(joined, includeMusic)
	if fallback && len(choices) == 0 {
		return nil, errIntegrationResponse
	}
	return choices, nil
}

func (table tautulliLibrariesTable) complete(modern bool) bool {
	if table.Data == nil || len(table.Data) >= maximumDiscoveryChoices {
		return false
	}
	count, err := table.RecordsFiltered.Int64()
	if err != nil || count != int64(len(table.Data)) {
		return false
	}
	// Pre-archive versions always filter deleted rows from recordsFiltered,
	// but recordsTotal includes them.
	total, err := table.RecordsTotal.Int64()
	return err == nil && total >= count && (!modern || total == count)
}

func groupLibraryRows(rows []map[string]any) map[string][]map[string]any {
	result := make(map[string][]map[string]any)
	for _, row := range rows {
		if id := discoveryID(row["section_id"]); id != "" {
			result[id] = append(result[id], row)
		}
	}
	return result
}

func hasLibraryArchiveField(rows []map[string]any) bool {
	for _, row := range rows {
		if _, exists := row["is_archived"]; exists {
			return true
		}
	}
	return false
}

func sameLibraryType(a, b map[string]any) bool {
	first, _ := a["section_type"].(string)
	second, _ := b["section_type"].(string)
	return first != "" && strings.EqualFold(first, second)
}

func currentLibraryPolicy(live map[string]any, names, details []map[string]any, modern, haveNames bool, machine string) map[string]any {
	var active map[string]any
	visible := 0
	for _, row := range details {
		enabled, known := libraryFlag(row["is_active"])
		if !known {
			return nil
		}
		deleted := false
		if modern {
			_, knownArchive := libraryFlag(row["is_archived"])
			var knownDeleted bool
			deleted, knownDeleted = libraryFlag(row["deleted_section"])
			if !knownArchive || !knownDeleted {
				return nil
			}
		}
		if !deleted {
			visible++
		}
		if enabled {
			if active != nil {
				return nil
			}
			active = row
		}
	}
	machine = strings.TrimSpace(machine)
	if active == nil || !sameLibraryType(live, active) || machine == "" || active["server_id"] != machine {
		return nil
	}
	if !haveNames {
		return active
	}
	if visible < len(names) {
		return nil
	}
	if integrationTruthy(active["deleted_section"]) {
		return active // Deleted entries never appear in the names list.
	}
	// The two sequential snapshots must agree about an eligible name.
	for _, name := range names {
		archived, known := libraryFlag(name["is_archived"])
		if sameLibraryType(name, active) && (!modern || known && archived == integrationTruthy(active["is_archived"])) {
			return active
		}
	}
	return nil
}

// Restrict identity evidence to Tautulli's explicit binary flags.
func libraryFlag(value any) (bool, bool) {
	return integrationFlag(fmt.Sprint(value))
}

func normalizeScopedLibraries(values []map[string]any, includeMusic bool) []DiscoveredLibrary {
	result := make([]DiscoveredLibrary, 0, min(len(values), maximumDiscoveryChoices))
	seen := make(map[string]struct{})
	for _, value := range values {
		id := discoveryID(value["section_id"])
		mediaType := strings.ToLower(sanitizeEvidence(fmt.Sprint(value["section_type"]), 16))
		if id == "" || mediaType != "movie" && mediaType != "show" && !(includeMusic && mediaType == "artist") {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		name := sanitizeEvidence(fmt.Sprint(value["section_name"]), 100)
		if name == "" || name == "<nil>" {
			name = "Library " + id
		}
		count := sanitizeNumericEvidence(value["count"])
		availability := "active"
		invalidPolicy := false
		for _, key := range []string{"is_archived", "deleted_section"} {
			if flag, present := value[key]; present {
				if _, known := libraryFlag(flag); !known {
					invalidPolicy = true
				}
			}
		}
		active, knownActive := libraryFlag(value["is_active"])
		switch {
		case invalidPolicy || integrationTruthy(value["availability_unknown"]):
			availability = "unavailable"
		case integrationTruthy(value["deleted_section"]):
			availability = "deleted"
		case integrationTruthy(value["is_archived"]):
			availability = "archived"
		case !knownActive && value["is_active"] != nil:
			availability = "unavailable"
		case !active:
			availability = "inactive"
		}
		result = append(result, DiscoveredLibrary{ID: id, Name: name, MediaType: mediaType, ItemCount: count, Availability: availability})
		if len(result) == maximumDiscoveryChoices {
			break
		}
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].MediaType != result[j].MediaType {
			return result[i].MediaType < result[j].MediaType
		}
		first, second := strings.ToLower(result[i].Name), strings.ToLower(result[j].Name)
		if first == second {
			return result[i].ID < result[j].ID
		}
		return first < second
	})
	return result
}

func normalizeDiscoveredUsers(names, details []map[string]any, legacyRules map[string]struct{}, emailOverrides map[string]string) ([]DiscoveredUser, int) {
	detailsByID := make(map[string]map[string]any)
	namesByID := make(map[string]map[string]any)
	nameByID := make(map[string]string)
	ids := make([]string, 0, len(names)+len(details))
	seen := make(map[string]struct{})
	addID := func(id string) {
		if id == "" {
			return
		}
		if _, exists := seen[id]; exists {
			return
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	for _, value := range details {
		id := discoveryUserID(value["user_id"])
		if id != "" {
			detailsByID[id] = value
			addID(id)
		}
	}
	for _, value := range names {
		id := discoveryUserID(value["user_id"])
		if id != "" {
			namesByID[id] = value
			nameByID[id] = sanitizeEvidence(fmt.Sprint(value["friendly_name"]), 100)
			addID(id)
		}
	}
	result := make([]DiscoveredUser, 0, min(len(ids), maximumDiscoveryChoices))
	matchedLegacyRules := make(map[string]struct{})
	for _, id := range ids {
		detail, hasDetails := detailsByID[id]
		name := sanitizeEvidence(fmt.Sprint(detail["friendly_name"]), 100)
		if name == "" || name == "<nil>" {
			name = nameByID[id]
		}
		if name == "" || name == "<nil>" {
			name = sanitizeEvidence(fmt.Sprint(detail["username"]), 100)
		}
		if name == "" || name == "<nil>" {
			name = "User " + id
		}
		eligibility := "unknown"
		needsDeliveryAddress := false
		legacyRuleExcluded := false
		archived := integrationTruthy(detail["is_archived"]) || integrationTruthy(namesByID[id]["is_archived"])
		deleted := integrationTruthy(detail["deleted_user"])
		if hasDetails {
			eligibility = "skipped"
			nativeEmail := discoveredUserEmail(detail)
			if integrationTruthy(detail["is_active"]) {
				if nativeEmail != "" && nativeEmail != "<nil>" {
					eligibility = "eligible"
				} else {
					eligibility = "address-needed"
					needsDeliveryAddress = true
				}
			}
			effectiveEmail := nativeEmail
			if effectiveEmail == "" || effectiveEmail == "<nil>" {
				effectiveEmail = strings.ToLower(strings.TrimSpace(emailOverrides[id]))
			}
			if _, excluded := legacyRules[effectiveEmail]; excluded {
				legacyRuleExcluded = true
				matchedLegacyRules[effectiveEmail] = struct{}{}
			}
		}
		if archived {
			eligibility = "archived"
			needsDeliveryAddress = false
		}
		if deleted {
			eligibility = "deleted"
			needsDeliveryAddress = false
		}
		result = append(result, DiscoveredUser{ID: id, Name: name, Eligibility: eligibility, NeedsDeliveryAddress: needsDeliveryAddress, Role: discoveredUserRole(detail), LegacyRuleExcluded: legacyRuleExcluded, Archived: archived, Deleted: deleted})
		if len(result) == maximumDiscoveryChoices {
			break
		}
	}
	sort.Slice(result, func(i, j int) bool { return strings.ToLower(result[i].Name) < strings.ToLower(result[j].Name) })
	return result, len(matchedLegacyRules)
}

func mergeDiscoveredUserDetails(primary, fallback []map[string]any) []map[string]any {
	result := make([]map[string]any, 0, len(primary)+len(fallback))
	byID := make(map[string]map[string]any, len(primary)+len(fallback))
	for _, source := range primary {
		id := discoveryUserID(source["user_id"])
		if id == "" {
			continue
		}
		copyOfSource := make(map[string]any, len(source))
		for key, value := range source {
			copyOfSource[key] = value
		}
		byID[id] = copyOfSource
		result = append(result, copyOfSource)
	}
	for _, source := range fallback {
		id := discoveryUserID(source["user_id"])
		if id == "" {
			continue
		}
		if existing, ok := byID[id]; ok {
			for key, value := range source {
				if discoveryValueMissing(existing[key]) && !discoveryValueMissing(value) {
					existing[key] = value
				}
			}
			continue
		}
		copyOfSource := make(map[string]any, len(source))
		for key, value := range source {
			copyOfSource[key] = value
		}
		byID[id] = copyOfSource
		result = append(result, copyOfSource)
	}
	return result
}

func discoveredUserEmail(detail map[string]any) string {
	for _, key := range []string{"email", "user_email"} {
		value := strings.ToLower(strings.TrimSpace(fmt.Sprint(detail[key])))
		if value != "" && value != "<nil>" {
			return value
		}
	}
	return ""
}

func discoveryValueMissing(value any) bool {
	if value == nil {
		return true
	}
	if text, ok := value.(string); ok {
		text = strings.TrimSpace(text)
		return text == "" || text == "<nil>"
	}
	return false
}

func normalizedLegacyExclusionRules(value any) map[string]struct{} {
	result := make(map[string]struct{})
	appendRule := func(candidate any) {
		text, ok := candidate.(string)
		if !ok {
			return
		}
		text = strings.ToLower(strings.TrimSpace(text))
		if text != "" {
			result[text] = struct{}{}
		}
	}
	switch typed := value.(type) {
	case []any:
		for _, candidate := range typed {
			appendRule(candidate)
		}
	case []string:
		for _, candidate := range typed {
			appendRule(candidate)
		}
	}
	return result
}

func normalizedDiscoveryUserEmailOverrides(value any) map[string]string {
	result := make(map[string]string)
	appendOverride := func(id string, candidate any) {
		address, ok := candidate.(string)
		if !ok {
			return
		}
		address = strings.ToLower(strings.TrimSpace(address))
		if validTautulliUserID(id) && address != "" {
			result[id] = address
		}
	}
	switch typed := value.(type) {
	case map[string]any:
		for id, candidate := range typed {
			appendOverride(strings.TrimSpace(id), candidate)
		}
	case map[string]string:
		for id, candidate := range typed {
			appendOverride(strings.TrimSpace(id), candidate)
		}
	}
	return result
}

func discoveredUserRole(detail map[string]any) string {
	for _, key := range []string{"is_owner", "is_plex_owner", "is_server_owner"} {
		if integrationTruthy(detail[key]) {
			return "owner"
		}
	}
	for _, key := range []string{"is_admin", "is_administrator"} {
		if integrationTruthy(detail[key]) {
			return "administrator"
		}
	}
	return ""
}

func suggestedPreviewUserID(users []DiscoveredUser) string {
	owners := []string{}
	administrators := []string{}
	for _, user := range users {
		if !validTautulliUserID(user.ID) || user.LegacyRuleExcluded || user.Archived || user.Deleted || user.Eligibility == "skipped" {
			continue
		}
		switch user.Role {
		case "owner":
			owners = append(owners, user.ID)
		case "administrator":
			administrators = append(administrators, user.ID)
		}
	}
	if len(owners) == 1 {
		return owners[0]
	}
	if len(owners) == 0 && len(administrators) == 1 {
		return administrators[0]
	}
	return ""
}

func discoveryID(value any) string {
	text := strings.TrimSpace(fmt.Sprint(value))
	if len(text) == 0 || len(text) > 20 {
		return ""
	}
	for _, character := range text {
		if character < '0' || character > '9' {
			return ""
		}
	}
	return text
}

func discoveryUserID(value any) string {
	id := discoveryID(value)
	if !validTautulliUserID(id) {
		return ""
	}
	return id
}

func hasReservedDiscoveredUser(users []map[string]any) bool {
	for _, user := range users {
		if reservedTautulliUserID(discoveryID(user["user_id"])) {
			return true
		}
	}
	return false
}

func sanitizeNumericEvidence(value any) string {
	text := discoveryID(value)
	if len(text) > 10 {
		return ""
	}
	return text
}

func activeLibraryCount(libraries []DiscoveredLibrary) int {
	count := 0
	for _, library := range libraries {
		if library.Availability == "active" {
			count++
		}
	}
	return count
}

func verifyTautulli(ctx context.Context, client *http.Client, values map[string]any) (IntegrationCheckStep, tautulliServerData) {
	base, err := parseLANBaseURL(configMapString(values, "TautulliUrl"))
	if err != nil {
		return failedIntegrationStep("tautulli", err), tautulliServerData{}
	}
	apiKey := configMapString(values, "ApiKey")
	var info struct {
		Version string `json:"tautulli_version"`
	}
	if err := tautulliCommand(ctx, client, base, apiKey, "get_tautulli_info", &info); err != nil {
		return failedIntegrationStep("tautulli", err), tautulliServerData{}
	}
	var users []json.RawMessage
	if err := tautulliCommand(ctx, client, base, apiKey, "get_user_names", &users); err != nil {
		return failedIntegrationStep("tautulli", err), tautulliServerData{}
	}
	libraries, err := discoverTautulliLibraries(ctx, client, base, apiKey)
	if err != nil {
		return failedIntegrationStep("tautulli", err), tautulliServerData{}
	}
	selectable := activeLibraryCount(libraries)
	if selectable == 0 {
		return IntegrationCheckStep{Service: "tautulli", State: "failed", Summary: "API authentication worked, but no active movie or TV libraries were reported."}, tautulliServerData{}
	}
	serverData := tautulliServerData{}
	_ = tautulliCommand(ctx, client, base, apiKey, "get_server_info", &serverData)
	version := sanitizeEvidence(info.Version, 64)
	if version == "" {
		version = "version not reported"
	}
	summary := fmt.Sprintf("Authenticated Tautulli API %s; %d users and %d active movie/TV libraries were reported.", version, len(users), selectable)
	return IntegrationCheckStep{Service: "tautulli", State: "passed", Summary: summary}, serverData
}

func verifyPlex(ctx context.Context, client *http.Client, values map[string]any, serverData tautulliServerData) IntegrationCheckStep {
	serverURL := configMapString(values, "PlexServerUrl")
	token := runtimePlexToken(values)
	if serverURL == "" {
		serverURL = strings.TrimSpace(serverData.PMSURL)
	}
	if serverURL == "" || token == "" {
		summary := "Direct Plex was not tested because a URL/token pair is not available to the Manager; Tautulli core access was tested separately."
		if serverURL == "" && token != "" {
			summary = "Direct Plex was not tested because no server URL was configured or reported by Tautulli; a runtime token is available."
		} else if serverURL != "" && token == "" {
			summary = "Direct Plex was not tested because no stored or supported runtime Plex token is available."
		}
		return IntegrationCheckStep{
			Service: "plex",
			State:   "skipped",
			Summary: summary,
		}
	}
	base, err := parseLANBaseURL(serverURL)
	if err != nil {
		return failedIntegrationStep("plex", err)
	}
	identityBody, err := plexRequest(ctx, client, integrationEndpoint(base, "identity"), token)
	if err != nil {
		return failedIntegrationStep("plex", err)
	}
	libraryBody, err := plexRequest(ctx, client, integrationEndpoint(base, "library/sections"), token)
	if err != nil {
		return failedIntegrationStep("plex", err)
	}
	identity, identityOK := plexMediaContainer(identityBody)
	_, librariesOK := plexMediaContainer(libraryBody)
	if !identityOK || !librariesOK {
		return failedIntegrationStep("plex", errIntegrationResponse)
	}
	if expected := strings.TrimSpace(serverData.PMSIdentifier); expected != "" && identity != "" && !strings.EqualFold(expected, identity) {
		return IntegrationCheckStep{Service: "plex", State: "failed", Summary: "Plex answered both requests, but its server identity did not match the Plex server reported by Tautulli."}
	}
	return IntegrationCheckStep{Service: "plex", State: "passed", Summary: "Direct Plex identity and authenticated library requests succeeded against the configured server."}
}

func tautulliCommand(ctx context.Context, client *http.Client, base *url.URL, apiKey, command string, target any) error {
	return tautulliCommandWithParams(ctx, client, base, apiKey, command, nil, target)
}

func tautulliCommandWithParams(ctx context.Context, client *http.Client, base *url.URL, apiKey, command string, params url.Values, target any) error {
	endpoint := integrationEndpoint(base, "api/v2")
	query := endpoint.Query()
	query.Set("cmd", command)
	for key, values := range params {
		if strings.EqualFold(key, "apikey") {
			continue
		}
		query.Del(key)
		for _, value := range values {
			query.Add(key, value)
		}
	}
	endpoint.RawQuery = query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return errIntegrationResponse
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("X-Api-Key", apiKey)
	// Refuse redirects even when a caller supplies its own client: custom
	// headers otherwise survive redirects to a different host in net/http.
	requestClient := *client
	requestClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	response, err := requestClient.Do(request)
	if err != nil {
		return classifyIntegrationTransportError(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
			return fmt.Errorf("authentication rejected: HTTP %d", response.StatusCode)
		}
		return fmt.Errorf("unexpected HTTP status: %d", response.StatusCode)
	}
	body, err := readLimitedIntegrationBody(response.Body)
	if err != nil {
		return err
	}
	var envelope tautulliEnvelope
	if json.Unmarshal(body, &envelope) != nil || !strings.EqualFold(envelope.Response.Result, "success") || len(envelope.Response.Data) == 0 {
		return errIntegrationResponse
	}
	decoder := json.NewDecoder(bytes.NewReader(envelope.Response.Data))
	decoder.UseNumber()
	if decoder.Decode(target) != nil {
		return errIntegrationResponse
	}
	return nil
}

func plexRequest(ctx context.Context, client *http.Client, endpoint *url.URL, token string) ([]byte, error) {
	return requestPlexResource(ctx, client, endpoint, token, "application/json, application/xml;q=0.9")
}

func requestPlexResource(ctx context.Context, client *http.Client, endpoint *url.URL, token, accept string) ([]byte, error) {
	body, _, err := requestPlexPage(ctx, client, endpoint, token, accept, 0)
	return body, err
}

func requestPlexPage(ctx context.Context, client *http.Client, endpoint *url.URL, token, accept string, pageSize int) ([]byte, http.Header, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, nil, errIntegrationResponse
	}
	request.Header.Set("Accept", accept)
	request.Header.Set("X-Plex-Token", token)
	request.Header.Set("X-Plex-Client-Identifier", "TautWeekly-Manager")
	if pageSize > 0 {
		request.Header.Set("X-Plex-Container-Start", "0")
		request.Header.Set("X-Plex-Container-Size", strconv.Itoa(pageSize))
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, nil, classifyIntegrationTransportError(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
			return nil, nil, fmt.Errorf("authentication rejected: HTTP %d", response.StatusCode)
		}
		if response.StatusCode == http.StatusNotFound {
			return nil, nil, errPlexNotFound
		}
		return nil, nil, fmt.Errorf("unexpected HTTP status: %d", response.StatusCode)
	}
	body, err := readLimitedIntegrationBody(response.Body)
	return body, response.Header, err
}

func newLANOnlyHTTPClient() *http.Client {
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 15 * time.Second}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           lanOnlyDialContext(dialer),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          4,
		IdleConnTimeout:       15 * time.Second,
		TLSHandshakeTimeout:   8 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second,
	}
	return &http.Client{
		Transport: transport,
		Timeout:   15 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return errors.New("redirects are disabled for integration verification")
		},
	}
}

func lanOnlyDialContext(dialer *net.Dialer) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, errLANOnlyDestination
		}
		addresses, err := resolveLANAddresses(ctx, host)
		if err != nil {
			return nil, err
		}
		var lastErr error
		for _, ip := range addresses {
			connection, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if dialErr == nil {
				return connection, nil
			}
			lastErr = dialErr
		}
		if lastErr != nil {
			return nil, errIntegrationConnection
		}
		return nil, errLANOnlyDestination
	}
}

func resolveLANAddresses(ctx context.Context, host string) ([]net.IP, error) {
	if parsed := net.ParseIP(strings.Trim(host, "[]")); parsed != nil {
		if !allowedLANIP(parsed) {
			return nil, errLANOnlyDestination
		}
		return []net.IP{parsed}, nil
	}
	addresses, err := net.DefaultResolver.LookupIP(ctx, "ip", host)
	if err != nil || len(addresses) == 0 {
		return nil, errIntegrationConnection
	}
	for _, address := range addresses {
		if !allowedLANIP(address) {
			return nil, errLANOnlyDestination
		}
	}
	return addresses, nil
}

func allowedLANIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate()
}

func parseLANBaseURL(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" || parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, errIntegrationResponse
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errIntegrationResponse
	}
	if parsed.Port() != "" {
		port, err := strconv.Atoi(parsed.Port())
		if err != nil || port < 1 || port > 65535 {
			return nil, errIntegrationResponse
		}
	}
	if ip := net.ParseIP(parsed.Hostname()); ip != nil && !allowedLANIP(ip) {
		return nil, errLANOnlyDestination
	}
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	parsed.RawPath = ""
	return parsed, nil
}

func integrationEndpoint(base *url.URL, suffix string) *url.URL {
	endpoint := *base
	endpoint.Path = strings.TrimRight(base.Path, "/") + "/" + strings.TrimLeft(suffix, "/")
	endpoint.RawPath = ""
	endpoint.RawQuery = ""
	endpoint.Fragment = ""
	return &endpoint
}

func readLimitedIntegrationBody(reader io.Reader) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(reader, maximumIntegrationResponseBytes+1))
	if err != nil || len(body) > maximumIntegrationResponseBytes {
		return nil, errIntegrationResponse
	}
	return body, nil
}

func plexMediaContainer(body []byte) (string, bool) {
	var jsonEnvelope struct {
		MediaContainer struct {
			MachineIdentifier string `json:"machineIdentifier"`
		} `json:"MediaContainer"`
	}
	if json.Unmarshal(body, &jsonEnvelope) == nil && strings.Contains(string(body), `"MediaContainer"`) {
		return strings.TrimSpace(jsonEnvelope.MediaContainer.MachineIdentifier), true
	}
	var xmlEnvelope struct {
		XMLName           xml.Name `xml:"MediaContainer"`
		MachineIdentifier string   `xml:"machineIdentifier,attr"`
	}
	if xml.Unmarshal(body, &xmlEnvelope) == nil && xmlEnvelope.XMLName.Local == "MediaContainer" {
		return strings.TrimSpace(xmlEnvelope.MachineIdentifier), true
	}
	return "", false
}

func failedIntegrationStep(service string, err error) IntegrationCheckStep {
	summary := "The configured service could not be verified. Confirm its address, credentials, and availability from this Manager runtime."
	switch {
	case errors.Is(err, errLANOnlyDestination):
		summary = "The configured destination was blocked because it did not resolve exclusively to private or loopback addresses."
	case errors.Is(err, errIntegrationConnection), errors.Is(err, context.DeadlineExceeded):
		summary = "The configured service could not be reached before the verification timeout."
	case strings.Contains(err.Error(), "authentication rejected"):
		summary = "The service rejected the configured credential. The credential value was not returned or logged."
	case strings.Contains(err.Error(), "unexpected HTTP status"):
		summary = "The service answered, but its HTTP status did not match the expected API contract."
	case errors.Is(err, errIntegrationResponse):
		summary = "The service answered, but its response did not match the expected API contract."
	}
	return IntegrationCheckStep{Service: service, State: "failed", Summary: summary}
}

func classifyIntegrationTransportError(err error) error {
	if errors.Is(err, errLANOnlyDestination) {
		return errLANOnlyDestination
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	return errIntegrationConnection
}

func configMapString(values map[string]any, name string) string {
	value, _ := values[name].(string)
	return strings.TrimSpace(value)
}

func integrationTruthy(value any) bool {
	truthy, _ := integrationFlag(value)
	return truthy
}

func integrationFlag(value any) (bool, bool) {
	switch typed := value.(type) {
	case bool:
		return typed, true
	case int:
		return typed != 0, true
	case int64:
		return typed != 0, true
	case float64:
		return typed != 0, true
	case json.Number:
		value, err := typed.Int64()
		return value != 0, err == nil
	case string:
		switch strings.ToLower(strings.TrimSpace(typed)) {
		case "1", "true":
			return true, true
		case "0", "false":
			return false, true
		}
	default:
	}
	return false, false
}

func sanitizeEvidence(value string, maximum int) string {
	value = strings.Map(func(character rune) rune {
		if character < 32 || character == 127 {
			return -1
		}
		return character
	}, strings.TrimSpace(value))
	if len(value) > maximum {
		value = value[:maximum]
	}
	return value
}
