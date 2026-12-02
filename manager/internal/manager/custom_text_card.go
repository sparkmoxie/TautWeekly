package manager

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	customCardBodyKey      = "CustomTextCardBody"
	customCardDocumentKey  = "CustomTextCardDocument"
	customCardBodyMax      = 2000
	customCardParagraphMax = 100
	customCardRunMax       = 500
	customCardImageMax     = 3
	customCardImageBytes   = 128 << 10
	customCardImagePixels  = 2048
	customCardAltMax       = 160
	customCardURLMax       = 2048
)

// A document is optional. The original body remains available for legacy
// configurations and installations that do not understand the document.
func validateCustomCardDocument(value any) (map[string]any, string, string) {
	if value == nil {
		return nil, "", ""
	}
	document, ok := value.(map[string]any)
	if !ok || !customCardKeys(document, "version", "paragraphs", "images") || document["version"] != json.Number("1") {
		return nil, "", "The card body has an unsupported document format."
	}
	paragraphs, ok := document["paragraphs"].([]any)
	if !ok || len(paragraphs) == 0 || len(paragraphs) > customCardParagraphMax {
		return nil, "", "Use between 1 and 100 paragraphs."
	}
	images := map[string]any{}
	if value, present := document["images"]; present {
		images, ok = value.(map[string]any)
		if !ok || len(images) > customCardImageMax {
			return nil, "", "Use up to three local images in the card body."
		}
	}
	usedImages := make(map[string]any, len(images))
	var fallback strings.Builder
	runCount := 0
	for index, value := range paragraphs {
		paragraph, ok := value.(map[string]any)
		if !ok || !customCardKeys(paragraph, "align", "runs") || !customCardOption(paragraph, "align", "left", "center", "right") {
			return nil, "", "Choose left, center, or right alignment for each paragraph."
		}
		runs, ok := paragraph["runs"].([]any)
		runCount += len(runs)
		if !ok || runCount > customCardRunMax {
			return nil, "", "The card body contains too many formatting changes."
		}
		if index > 0 {
			fallback.WriteByte('\n')
		}
		for _, value := range runs {
			run, ok := value.(map[string]any)
			if !ok {
				return nil, "", "The card body contains unsupported formatting."
			}
			if emoji, present := run["emoji"]; present {
				if emoji != "seerr" || !customCardKeys(run, "emoji") {
					return nil, "", "Choose a bundled emoji from the card editor."
				}
				fallback.WriteString("Seerr")
				continue
			}
			if imageID, hasImage := run["image"]; hasImage {
				key, keyOK := imageID.(string)
				alt, altOK := run["alt"].(string)
				if !keyOK || !altOK || !customCardKeys(run, "image", "alt") || !customCardHasText(alt) ||
					utf8.RuneCountInString(alt) > customCardAltMax || strings.IndexFunc(alt, unicode.IsControl) >= 0 {
					return nil, "", "Give each card image a description of 160 characters or fewer."
				}
				if _, seen := usedImages[key]; !seen {
					if !validCustomCardImage(key, images[key]) {
						return nil, "", "Use PNG, JPEG, or GIF images up to 128 KiB and 2048 × 2048 pixels."
					}
					usedImages[key] = images[key]
				}
				fallback.WriteString(alt)
				continue
			}
			text, message := validateCustomCardTextRun(run)
			if message != "" {
				return nil, "", message
			}
			fallback.WriteString(text)
		}
	}
	plain := fallback.String()
	if len(usedImages) != len(images) {
		return nil, "", "Remove images that are no longer used in the card body."
	}
	if !customCardHasText(plain) {
		return nil, "", "Enter card body text or add an image with a description."
	}
	if utf8.RuneCountInString(plain) > customCardBodyMax {
		return nil, "", "Use 2000 characters or fewer in the card body."
	}
	return document, plain, ""
}

func validateCustomCardTextRun(run map[string]any) (string, string) {
	text, ok := run["text"].(string)
	if !ok || text == "" || !customCardKeys(run, "text", "bold", "italic", "href", "size", "color") ||
		!customCardOption(run, "size", "sm", "md", "lg") ||
		!customCardOption(run, "color", "#e5a00d", "#72aef7", "#82d5a5", "#f99ca5", "#c8adff") ||
		strings.IndexFunc(text, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }) >= 0 {
		return "", "The card body contains unsupported formatting."
	}
	for _, key := range []string{"bold", "italic"} {
		if value, present := run[key]; present {
			if _, ok := value.(bool); !ok {
				return "", "The card body contains unsupported formatting."
			}
		}
	}
	if value, present := run["href"]; present {
		href, ok := value.(string)
		if !ok || !validCustomCardURL(href) {
			return "", "Enter a complete http:// or https:// link without credentials."
		}
	}
	return text, ""
}

func customCardKeys(object map[string]any, allowed ...string) bool {
	for key := range object {
		found := false
		for _, candidate := range allowed {
			if key == candidate {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func customCardOption(object map[string]any, key string, allowed ...string) bool {
	value, exists := object[key]
	if !exists {
		return true
	}
	text, ok := value.(string)
	if !ok {
		return false
	}
	for _, candidate := range allowed {
		if text == candidate {
			return true
		}
	}
	return false
}

func customCardHasText(text string) bool {
	return strings.IndexFunc(text, func(r rune) bool {
		return !unicode.IsSpace(r) && !strings.ContainsRune("\u200b\u200c\u200d\u2060\ufeff", r)
	}) >= 0
}

func validCustomCardURL(href string) bool {
	if len(href) > customCardURLMax || strings.ContainsRune(href, '\\') ||
		strings.IndexFunc(href, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		return false
	}
	parsed, err := url.Parse(href)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" || parsed.User != nil {
		return false
	}
	if port := parsed.Port(); port != "" {
		_, err = strconv.ParseUint(port, 10, 16)
	}
	return err == nil
}

func validCustomCardImage(key string, value any) bool {
	asset, ok := value.(map[string]any)
	if !ok || len(key) != sha256.Size*2 || !customCardKeys(asset, "data", "type") {
		return false
	}
	mediaType, typeOK := asset["type"].(string)
	data, dataOK := asset["data"].(string)
	if !typeOK || !dataOK || len(data) > base64.StdEncoding.EncodedLen(customCardImageBytes) {
		return false
	}
	raw, err := base64.StdEncoding.Strict().DecodeString(data)
	if err != nil || len(raw) == 0 || len(raw) > customCardImageBytes || strings.ContainsAny(data, "\r\n") {
		return false
	}
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != key {
		return false
	}
	switch mediaType {
	case "image/png":
		if !bytes.HasSuffix(raw, []byte("\x00\x00\x00\x00IEND\xae\x42\x60\x82")) {
			return false
		}
	case "image/jpeg":
		if !bytes.HasSuffix(raw, []byte("\xff\xd9")) {
			return false
		}
	case "image/gif":
		if !bytes.HasSuffix(raw, []byte(";")) {
			return false
		}
	default:
		return false
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(raw))
	return err == nil && "image/"+format == mediaType && config.Width > 0 && config.Height > 0 &&
		config.Width <= customCardImagePixels && config.Height <= customCardImagePixels
}

// Pixel decoding is only necessary for new writes. Editor loads and change
// comparisons check the bounded envelope, dimensions, and bytes' identity.
func decodeCustomCardImages(document any) bool {
	value, _ := document.(map[string]any)
	images, _ := value["images"].(map[string]any)
	for _, imageValue := range images {
		asset := imageValue.(map[string]any)
		raw, _ := base64.StdEncoding.DecodeString(asset["data"].(string))
		if _, _, err := image.Decode(bytes.NewReader(raw)); err != nil {
			return false
		}
	}
	return true
}
