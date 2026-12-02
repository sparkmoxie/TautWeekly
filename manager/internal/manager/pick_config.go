package manager

import (
	"encoding/json"
	"strings"
	"unicode"
)

const pickConfigKey = "PickOfTheWeek"

type pickSelection struct {
	RatingKey string `json:"ratingKey"`
	ServerID  string `json:"serverId"`
	SectionID string `json:"sectionId"`
	Type      string `json:"type"`
	Guid      string `json:"guid"`
}

func pickConfigField(name string) bool {
	return strings.HasPrefix(name, pickConfigKey)
}

func pickStorageName(name string) string {
	if name == "PickOfTheWeekStack" {
		return "ShowAutomatic"
	}
	return strings.TrimPrefix(name, pickConfigKey)
}

func editorPickValue(values map[string]any, definition configDefinition) any {
	pick, _ := values[pickConfigKey].(map[string]any)
	value, present := pick[pickStorageName(definition.Name)]
	if !present {
		return definition.Default
	}
	if definition.Type == "pick-selection" {
		if selection := pickSelectionFromDisk(value); selection != nil {
			return *selection
		}
		return nil
	}
	encoded, err := json.Marshal(value)
	if err == nil {
		if parsed, message := parseAndValidateConfigValue(encoded, definition); message == "" {
			return parsed
		}
	}
	return definition.Default
}

func pickSelectionFromDisk(value any) *pickSelection {
	fields, _ := value.(map[string]any)
	selection := pickSelection{
		RatingKey: configMapString(fields, "RatingKey"),
		ServerID:  configMapString(fields, "ServerId"),
		SectionID: configMapString(fields, "SectionId"),
		Type:      configMapString(fields, "Type"),
		Guid:      configMapString(fields, "Guid"),
	}
	if !selection.valid() {
		return nil
	}
	return &selection
}

func storedPickValue(value any) any {
	if selection, ok := value.(pickSelection); ok {
		return map[string]any{
			"RatingKey": selection.RatingKey,
			"ServerId":  selection.ServerID,
			"SectionId": selection.SectionID,
			"Type":      selection.Type,
			"Guid":      selection.Guid,
		}
	}
	return value
}

func validatePickSelectionValue(value any) (any, string) {
	if value == nil {
		return nil, ""
	}
	fields, _ := value.(map[string]any)
	selection := pickSelection{
		RatingKey: configMapString(fields, "ratingKey"),
		ServerID:  configMapString(fields, "serverId"),
		SectionID: configMapString(fields, "sectionId"),
		Type:      configMapString(fields, "type"),
		Guid:      configMapString(fields, "guid"),
	}
	if len(fields) != 5 || !selection.valid() {
		return nil, "Choose a movie or TV show from the Plex results, or clear the selection."
	}
	return selection, ""
}

func (selection pickSelection) valid() bool {
	return validPickID(selection.RatingKey) && validPickID(selection.SectionID) &&
		validPickMachine(selection.ServerID) && validPickGuid(selection.Guid) &&
		(selection.Type == "movie" || selection.Type == "show")
}

func validPickID(value string) bool {
	return value != "" && value == discoveryID(value) && value[0] != '0'
}

func validPickMachine(value string) bool {
	if len(value) == 0 || len(value) > 128 {
		return false
	}
	for _, char := range value {
		if (char < 'a' || char > 'z') && (char < 'A' || char > 'Z') && (char < '0' || char > '9') && char != '-' && char != '_' {
			return false
		}
	}
	return true
}

func validPickGuid(value string) bool {
	return len(value) > 0 && len(value) <= 512 && strings.IndexFunc(value, func(char rune) bool {
		return unicode.IsControl(char) || unicode.IsSpace(char)
	}) < 0
}

func pickSelectionMatches(left, right *pickSelection) bool {
	return left != nil && right != nil && *left == *right
}
