package manager

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"strings"
	"testing"
	"time"
)

func TestManagerRichCardSaveRoundTrip(t *testing.T) {
	root := t.TempDir()
	request := validConfigSaveRequest(t, ReadConfigEditor(root))
	request.Secrets["ApiKey"] = SecretChange{Action: "replace", Value: "fictional-api-key"}
	request.Secrets["SmtpPassword"] = SecretChange{Action: "replace", Value: "fictional-smtp-password"}
	legacy := json.RawMessage(`"  **literal**\r\n\r\n<angle>  "`)
	request.Values[customCardBodyKey] = legacy
	request.Values["CustomTextCardEnabled"] = json.RawMessage("true")
	delete(request.Values, customCardDocumentKey)
	initial, issues, err := SaveConfig(root, request, time.Now)
	if err != nil || len(issues) != 0 || !initial.Saved {
		t.Fatalf("legacy save failed: fields=%v err=%v", issues, err)
	}
	pngBytes := new(bytes.Buffer)
	if err := png.Encode(pngBytes, image.NewRGBA(image.Rect(0, 0, 4, 2))); err != nil {
		t.Fatal(err)
	}
	hash := fmt.Sprintf("%x", sha256.Sum256(pngBytes.Bytes()))
	encodedImage := base64.StdEncoding.EncodeToString(pngBytes.Bytes())
	document := fmt.Sprintf(`{"version":1,"paragraphs":[
		{"align":"center","runs":[{"text":"🎬 "},{"emoji":"seerr"},{"text":" and "},{"emoji":"seerr"},{"text":" status","italic":true,"href":"https://www.githubstatus.com/"}]},
		{"runs":[{"image":%q,"alt":"Example icon"},{"image":%q,"alt":" again"}]}],
		"images":{%q:{"type":"image/png","data":%q}}}`, hash, hash, hash, encodedImage)
	request = validConfigSaveRequest(t, initial.Editor)
	request.Values[customCardDocumentKey] = json.RawMessage(document)
	result, issues, err := SaveConfig(root, request, time.Now)
	if err != nil || len(issues) != 0 || !result.Saved || !result.PostSave.GeneratePreviews {
		t.Fatalf("rich save failed: fields=%v err=%v plan=%+v", issues, err, result.PostSave)
	}
	view := ReadConfigEditor(root)
	if got := editorField(t, view, customCardBodyKey).Value; got != "🎬 Seerr and Seerr status\nExample icon again" {
		t.Fatalf("derived fallback = %q", got)
	}
	encoded, err := json.Marshal(editorField(t, view, customCardDocumentKey).Value)
	if err != nil || !strings.Contains(string(encoded), encodedImage) {
		t.Fatal("editor omitted the authored image")
	}
	if strings.Count(string(encoded), `{"emoji":"seerr"}`) != 2 {
		t.Fatal("editor did not preserve both bundled Seerr emoji runs")
	}
	redacted, err := json.Marshal(ReadRedactedConfig(root))
	if err != nil || bytes.Contains(redacted, []byte(encodedImage)) {
		t.Fatal("raw configuration summary exposed private image bytes")
	}
	request = validConfigSaveRequest(t, view)
	request.Values["CustomTextCardEnabled"] = json.RawMessage("false")
	disabled, issues, err := SaveConfig(root, request, time.Now)
	if err != nil || len(issues) != 0 || !disabled.Saved || !configComparisonEqual(
		editorField(t, disabled.Editor, customCardDocumentKey).Value, editorField(t, view, customCardDocumentKey).Value) {
		t.Fatalf("disable did not preserve the document: fields=%v err=%v", issues, err)
	}
	request = validConfigSaveRequest(t, disabled.Editor)
	request.Values[customCardDocumentKey] = json.RawMessage("null")
	request.Values[customCardBodyKey] = legacy
	cleared, issues, err := SaveConfig(root, request, time.Now)
	if err != nil || len(issues) != 0 || !cleared.Saved ||
		editorField(t, cleared.Editor, customCardDocumentKey).Value != nil ||
		editorField(t, cleared.Editor, customCardBodyKey).Value != "  **literal**\r\n\r\n<angle>  " {
		t.Fatalf("clear did not restore the literal legacy body: fields=%v err=%v", issues, err)
	}
}

func TestManagerRejectsUnsupportedRichCardInput(t *testing.T) {
	root := t.TempDir()
	request := validConfigSaveRequest(t, ReadConfigEditor(root))
	request.Secrets["ApiKey"] = SecretChange{Action: "replace", Value: "fictional-api-key"}
	request.Secrets["SmtpPassword"] = SecretChange{Action: "replace", Value: "fictional-smtp-password"}
	request.Values[customCardBodyKey] = json.RawMessage(`"Existing content"`)
	format := `{"version":1,"paragraphs":[{"runs":[%s]}]}`
	cases := map[string]string{
		"unsafe scheme":       fmt.Sprintf(format, `{"text":"Link","href":"javascript:alert(1)"}`),
		"private credentials": fmt.Sprintf(format, `{"text":"Link","href":"https://user:secret@example.org/"}`),
		"relative link":       fmt.Sprintf(format, `{"text":"Link","href":"//example.org/"}`),
		"backslash":           fmt.Sprintf(format, `{"text":"Link","href":"https://example.org\\other.test"}`),
		"port out of range":   fmt.Sprintf(format, `{"text":"Link","href":"https://example.org:65536/"}`),
		"inline CSS":          fmt.Sprintf(format, `{"text":"Text","style":"color:red"}`),
		"foreign palette":     fmt.Sprintf(format, `{"text":"Text","color":"#ff0000"}`),
		"unknown version":     `{"version":2,"paragraphs":[{"runs":[{"text":"Text"}]}]}`,
		"unreferenced asset":  `{"version":1,"paragraphs":[{"runs":[{"text":"Text"}]}],"images":{"value":{}}}`,
		"missing image":       fmt.Sprintf(format, `{"image":"abc","alt":"Example image"}`),
		"unapproved emoji":    fmt.Sprintf(format, `{"emoji":"https://example.org/seerr.png"}`),
		"non-string emoji":    fmt.Sprintf(format, `{"emoji":["seerr"]}`),
		"emoji with URL":      fmt.Sprintf(format, `{"emoji":"seerr","src":"https://example.org/seerr.png"}`),
		"invisible card":      fmt.Sprintf(format, `{"text":" \n\t\u200b\u200d "}`),
		"unicode over limit":  fmt.Sprintf(format, fmt.Sprintf(`{"text":"%s"}`, strings.Repeat("🎬", 2001))),
	}
	for name, document := range cases {
		t.Run(name, func(t *testing.T) {
			request.Values[customCardDocumentKey] = json.RawMessage(document)
			result, issues, err := SaveConfig(root, request, time.Now)
			if err != nil || result.Saved || issues[customCardDocumentKey] == "" {
				t.Fatalf("invalid body accepted: fields=%v err=%v", issues, err)
			}
		})
	}
}
