// Package release reads the release record of one app. The README explains the format.
package release

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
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
	versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$`)
	namePattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
)

// Text holds one message by language; zh-CN and en are always there.
type Text map[string]string

type File struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	SHA512 string `json:"sha512"` // base64, as electron-updater wants it
	// URLs are tried in order. The hash decides what is accepted.
	URLs []string `json:"urls,omitempty"`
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
	Version     string          `json:"version"`
	PublishedAt time.Time       `json:"published_at"`
	Notes       Text            `json:"notes"`
	Files       map[string]File `json:"files"`
	Notices     []Notice        `json:"notices"`
	// Previous is what a user can go back to when no older installer is kept.
	Previous *Previous `json:"previous,omitempty"`
}

type Previous struct {
	Version string          `json:"version"`
	Files   map[string]File `json:"files"`
}

// Secure says whether what comes from u is what its server sent: over https, or from
// this computer.
func Secure(u *url.URL) bool {
	if u.Scheme == "https" {
		return u.Host != ""
	}
	ip := net.ParseIP(u.Hostname())
	return u.Scheme == "http" && (u.Hostname() == "localhost" || ip != nil && ip.IsLoopback())
}

// Read accepts a record only for this app and channel.
func Read(data []byte, app, channel string) (*Record, error) {
	r, err := read(data, app, channel)
	if err != nil {
		return nil, fmt.Errorf("release record: %w", err)
	}
	return r, nil
}

func read(data []byte, app, channel string) (*Record, error) {
	if len(data) > MaxBytes {
		return nil, errors.New("too large")
	}
	v, err := strictjson.Decode(data)
	if err != nil {
		return nil, err
	}
	o, _ := v.(strictjson.Object)
	if version, ok := strictjson.Positive(o["schema_version"]); o["schema"] != Schema || !ok || version != 1 {
		return nil, errors.New("unsupported schema")
	}
	if o["app"] != app {
		return nil, errors.New("made for another app")
	}
	if o["channel"] != channel {
		return nil, errors.New("made for another channel")
	}
	r := &Record{App: app, Channel: channel, Notices: []Notice{}}
	if r.Version, _ = o["version"].(string); !versionPattern.MatchString(r.Version) {
		return nil, errors.New("invalid version")
	}
	if r.PublishedAt, err = readTime(o["published_at"]); err != nil {
		return nil, errors.New("invalid date")
	}
	if r.Notes, err = readText(o["notes"], "notes"); err != nil {
		return nil, err
	}
	if r.Files, err = readFiles(o["files"]); err != nil {
		return nil, err
	}
	if v, given := o["previous"]; given {
		p, _ := v.(strictjson.Object)
		r.Previous = &Previous{}
		if r.Previous.Version, _ = p["version"].(string); !versionPattern.MatchString(r.Previous.Version) {
			return nil, errors.New("invalid previous version")
		}
		if r.Previous.Files, err = readFiles(p["files"]); err != nil {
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

func readFiles(v any) (map[string]File, error) {
	o, ok := v.(strictjson.Object)
	if !ok {
		return nil, errors.New("files are missing")
	}
	files := map[string]File{}
	for target, v := range o {
		if !slices.Contains(targets, target) {
			return nil, fmt.Errorf("unknown target %s", target)
		}
		f, err := readFile(v)
		if err != nil {
			return nil, err
		}
		files[target] = f
	}
	return files, nil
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
	rows, _ := o["urls"].([]any)
	if len(rows) == 0 || len(rows) > 8 {
		return f, errors.New("invalid file addresses")
	}
	for _, v := range rows {
		s, _ := v.(string)
		// electron-updater names the download after the address.
		if u, err := url.Parse(s); err != nil || !Secure(u) || path.Base(u.Path) != f.Name {
			return f, errors.New("invalid file address")
		}
		f.URLs = append(f.URLs, s)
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

// Compare orders two versions as semantic versioning does, with the sign of
// strings.Compare: a preview like 0.4.0-preview.1 comes before 0.4.0.
func Compare(a, b string) (int, error) {
	x, y := versionPattern.FindStringSubmatch(a), versionPattern.FindStringSubmatch(b)
	if x == nil || y == nil {
		return 0, fmt.Errorf("invalid version %q or %q", a, b)
	}
	for i := 1; i <= 3; i++ {
		if n := compareNumbers(x[i], y[i]); n != 0 {
			return n, nil
		}
	}
	if x[4] == "" || y[4] == "" {
		return strings.Compare(y[4], x[4]), nil // At most one is a preview.
	}
	return slices.CompareFunc(strings.Split(x[4], "."), strings.Split(y[4], "."), func(p, q string) int {
		if m, n := isNumber(p), isNumber(q); m && n {
			return compareNumbers(p, q)
		} else if m != n { // A number comes before a word.
			if m {
				return -1
			}
			return 1
		}
		return strings.Compare(p, q)
	}), nil
}

func isNumber(s string) bool { return strings.Trim(s, "0123456789") == "" }

func compareNumbers(a, b string) int {
	a, b = strings.TrimLeft(a, "0"), strings.TrimLeft(b, "0")
	if len(a) != len(b) {
		return len(a) - len(b)
	}
	return strings.Compare(a, b)
}
