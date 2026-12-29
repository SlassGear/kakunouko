// Package release reads the signed release record of one app. The README explains
// the format.
package release

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/SlassGear/kakunouko/libkakunouko/internal/strictjson"
)

const (
	Schema   = "slassgear.release"
	MaxBytes = 256 * 1024

	timeLayout = "2006-01-02T15:04:05Z"
)

var (
	targets        = []string{"windows-x64-nsis", "linux-x64-appimage"}
	versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$`)
	namePattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
)

// Text holds one message by language; zh-CN and en are always there.
type Text map[string]string

type File struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	SHA512 string `json:"sha512"` // base64, as electron-updater wants it
}

type Notice struct {
	ID    string    `json:"id"`
	Level string    `json:"level"`
	Until time.Time `json:"until"`
	Text  Text      `json:"text"`
}

type Record struct {
	App         string          `json:"app"`
	Channel     string          `json:"channel"`
	Sequence    int64           `json:"sequence"`
	Version     string          `json:"version"`
	PublishedAt time.Time       `json:"published_at"`
	Notes       Text            `json:"notes"`
	Files       map[string]File `json:"files"`
	Notices     []Notice        `json:"notices"`
}

type Options struct {
	// Keys maps key ids to the public keys built into the app.
	Keys         map[string]ed25519.PublicKey
	App, Channel string
	// LastSequence is the highest sequence this computer accepted. An older record
	// is refused although its signature is still valid.
	LastSequence int64
}

func Read(data []byte, opt Options) (*Record, error) {
	r, err := read(data, opt)
	if err != nil {
		return nil, fmt.Errorf("release record: %w", err)
	}
	return r, nil
}

func read(data []byte, opt Options) (*Record, error) {
	if len(data) > MaxBytes {
		return nil, errors.New("too large")
	}
	payload, err := open(data, opt.Keys)
	if err != nil {
		return nil, err
	}
	// Nothing in the payload is looked at before its signature has been checked.
	v, err := strictjson.Decode(payload)
	if err != nil {
		return nil, err
	}
	o, _ := v.(strictjson.Object)
	if version, ok := strictjson.Positive(o["schema_version"]); o["schema"] != Schema || !ok || version != 1 {
		return nil, errors.New("unsupported schema")
	}
	if o["app"] != opt.App {
		return nil, errors.New("made for another app")
	}
	if o["channel"] != opt.Channel {
		return nil, errors.New("made for another channel")
	}
	r := &Record{App: opt.App, Channel: opt.Channel, Files: map[string]File{}, Notices: []Notice{}}
	var ok bool
	if r.Sequence, ok = strictjson.Positive(o["sequence"]); !ok {
		return nil, errors.New("invalid sequence")
	}
	if r.Sequence < opt.LastSequence {
		return nil, errors.New("older than one already seen")
	}
	if r.Version, _ = o["version"].(string); !versionPattern.MatchString(r.Version) {
		return nil, errors.New("invalid version")
	}
	if r.PublishedAt, err = readTime(o["published_at"]); err != nil {
		return nil, errors.New("invalid date")
	}
	if r.Notes, err = readText(o["notes"], "notes"); err != nil {
		return nil, err
	}
	files, ok := o["files"].(strictjson.Object)
	if !ok {
		return nil, errors.New("files are missing")
	}
	for target, v := range files {
		if !slices.Contains(targets, target) {
			return nil, fmt.Errorf("unknown target %s", target)
		}
		if r.Files[target], err = readFile(v); err != nil {
			return nil, err
		}
	}
	notices, ok := o["notices"].([]any)
	if !ok || len(notices) > 20 {
		return nil, errors.New("invalid notices")
	}
	for _, v := range notices {
		n, err := readNotice(v)
		if err != nil {
			return nil, err
		}
		r.Notices = append(r.Notices, n)
	}
	return r, nil
}

// open returns the payload once one of the built-in keys has signed it.
func open(data []byte, keys map[string]ed25519.PublicKey) ([]byte, error) {
	v, err := strictjson.Decode(data)
	if err != nil {
		return nil, err
	}
	o, _ := v.(strictjson.Object)
	encoded, ok := o["payload"].(string)
	rows, rowsOK := o["signatures"].([]any)
	if !ok || !rowsOK || len(rows) > 8 {
		return nil, errors.New("not a signed record")
	}
	payload, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, errors.New("not a signed record")
	}
	for _, v := range rows {
		row, _ := v.(strictjson.Object)
		id, _ := row["key"].(string)
		text, _ := row["signature"].(string)
		signature, err := base64.StdEncoding.DecodeString(text)
		if key := keys[id]; err == nil && len(key) == ed25519.PublicKeySize && ed25519.Verify(key, payload, signature) {
			return payload, nil
		}
	}
	return nil, errors.New("no valid signature")
}

func readTime(v any) (time.Time, error) {
	s, _ := v.(string)
	return time.Parse(timeLayout, s)
}

func readText(v any, where string) (Text, error) {
	o, _ := v.(strictjson.Object)
	out := Text{}
	for lang, v := range o {
		s, ok := v.(string)
		if !ok || utf8.RuneCountInString(s) > 4000 {
			return nil, fmt.Errorf("invalid %s text", where)
		}
		out[lang] = s
	}
	if out["zh-CN"] == "" || out["en"] == "" {
		return nil, fmt.Errorf("%s needs zh-CN and en text", where)
	}
	return out, nil
}

func readFile(v any) (f File, err error) {
	o, _ := v.(strictjson.Object)
	if f.Name, _ = o["name"].(string); !namePattern.MatchString(f.Name) {
		return f, errors.New("invalid file name")
	}
	var ok bool
	if f.Size, ok = strictjson.Positive(o["size"]); !ok {
		return f, errors.New("invalid file size")
	}
	f.SHA512, _ = o["sha512"].(string)
	if sum, err := base64.StdEncoding.DecodeString(f.SHA512); err != nil || len(sum) != 64 {
		return f, errors.New("invalid sha512")
	}
	return f, nil
}

func readNotice(v any) (n Notice, err error) {
	o, _ := v.(strictjson.Object)
	n.ID, _ = o["id"].(string)
	n.Level, _ = o["level"].(string)
	n.Until, err = readTime(o["until"])
	if n.ID == "" || (n.Level != "info" && n.Level != "warning") || err != nil {
		return n, errors.New("invalid notice")
	}
	n.Text, err = readText(o["text"], "notice")
	return n, err
}

// Update is a newer version. File is nil when this computer cannot install it from
// within the app and the user has to download it.
type Update struct {
	Version string `json:"version"`
	Notes   Text   `json:"notes"`
	File    *File  `json:"file"`
}

// Update returns the newer version for this computer, or nil.
func (r *Record) Update(current, target string) (*Update, error) {
	order, err := Compare(r.Version, current)
	if err != nil || order <= 0 {
		return nil, err
	}
	u := &Update{Version: r.Version, Notes: r.Notes}
	if f, ok := r.Files[target]; ok {
		u.File = &f
	}
	return u, nil
}

// Current returns the notices that still apply.
func (r *Record) Current(now time.Time) []Notice {
	out := []Notice{}
	for _, n := range r.Notices {
		if n.Until.After(now) {
			out = append(out, n)
		}
	}
	return out
}

// Compare orders two versions like strings.Compare.
func Compare(a, b string) (int, error) {
	x, y := versionPattern.FindStringSubmatch(a), versionPattern.FindStringSubmatch(b)
	if x == nil || y == nil {
		return 0, fmt.Errorf("invalid version %q or %q", a, b)
	}
	for i := 1; i < len(x); i++ {
		m, _ := strconv.Atoi(x[i])
		n, _ := strconv.Atoi(y[i])
		if m != n {
			return m - n, nil
		}
	}
	return 0, nil
}
