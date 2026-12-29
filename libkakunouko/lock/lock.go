// Package lock reads the component lock an app ships: what it needs, pinned byte
// for byte. The README explains the format.
package lock

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/internal/strictjson"
)

const Schema = "slassgear.components"

const (
	Windows = "windows-x64"
	Linux   = "linux-x64"
	Any     = "any"

	Model = "model"
	Pack  = "pack"
)

var (
	platforms = []string{Windows, Linux}
	formats   = []string{"tar.gz", "tar.xz", "zip"}

	idPattern     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,79}$`)
	namePattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$`)
	sha256Pattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
	commitPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)
	sourcePattern = regexp.MustCompile(`^[A-Za-z0-9._/+-]+$`)
	// Windows refuses these as file names, whatever the extension.
	reserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$`)

	sourceFields = map[string][]string{
		"huggingface": {"repo", "revision", "file"},
		"modelscope":  {"repo", "revision", "file"},
		"github":      {"repo", "tag"},
		"url":         {"base"},
	}
)

type File struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// Source says where to download from. It never decides what is accepted.
type Source struct {
	Type     string `json:"type"`
	Repo     string `json:"repo,omitempty"`
	Revision string `json:"revision,omitempty"`
	File     string `json:"file,omitempty"`
	Tag      string `json:"tag,omitempty"`
	Base     string `json:"base,omitempty"`
}

func (s Source) URL(f File) string {
	switch s.Type {
	case "github":
		return "https://github.com/" + s.Repo + "/releases/download/" + s.Tag + "/" + f.Name
	case "url":
		return s.Base + f.Name
	case "huggingface":
		return "https://huggingface.co/" + s.Repo + "/resolve/" + s.Revision + "/" + s.File
	default:
		return "https://modelscope.cn/models/" + s.Repo + "/resolve/" + s.Revision + "/" + s.File
	}
}

// Receipt identifies an older install that holds the same content.
type Receipt struct {
	Receipt string `json:"receipt"`
	Field   string `json:"field"`
	Value   string `json:"value"`
}

type Component struct {
	ID       string    `json:"id"`
	Version  string    `json:"version"`
	Platform string    `json:"platform"`
	Kind     string    `json:"kind"`
	License  string    `json:"license"`
	Files    []File    `json:"files"`
	Sources  []Source  `json:"sources"`
	Path     string    `json:"path,omitempty"`   // model: place below the model folder
	Format   string    `json:"format,omitempty"` // pack: archive format of the joined files
	Checks   []string  `json:"checks,omitempty"` // pack: files that must exist after unpacking
	Adopt    []Receipt `json:"adopt,omitempty"`
	// pack: bytes on disk after unpacking, for the check of free space
	UnpackedSize int64 `json:"unpacked_size,omitempty"`
}

func (c Component) Size() (total int64) {
	for _, f := range c.Files {
		total += f.Size
	}
	return total
}

// Digest is the identity by content, so two apps that pin the same bytes share one
// install. Folder names on users' disks depend on it: never change it.
func (c Component) Digest() string {
	h := sha256.New()
	fmt.Fprintf(h, "%s %s\n", c.Kind, c.Format)
	for _, f := range c.Files {
		fmt.Fprintf(h, "%s %d\n", f.SHA256, f.Size)
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (c Component) Folder() string { return c.ID + "-" + c.Digest()[:16] }

type Feature struct {
	ID         string   `json:"id"`
	Components []string `json:"components"`
	// Title by locale, for programs that show the features of other tools.
	Title map[string]string `json:"title,omitempty"`
}

type Lock struct {
	App        string      `json:"app"`
	Components []Component `json:"components"`
	Features   []Feature   `json:"features"`
}

// Select returns the components one feature needs on a platform.
func (l *Lock) Select(feature, platform string) ([]Component, error) {
	if !slices.Contains(platforms, platform) {
		return nil, fmt.Errorf("unsupported platform: %s", platform)
	}
	i := slices.IndexFunc(l.Features, func(f Feature) bool { return f.ID == feature })
	if i < 0 {
		return nil, fmt.Errorf("unknown feature: %s", feature)
	}
	var found []Component
	for _, id := range l.Features[i].Components {
		j := slices.IndexFunc(l.Components, func(c Component) bool {
			return c.ID == id && (c.Platform == platform || c.Platform == Any)
		})
		if j < 0 {
			return nil, fmt.Errorf("%s is not available on %s: %s", feature, platform, id)
		}
		found = append(found, l.Components[j])
	}
	return found, nil
}

func Load(path string) (*Lock, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(data)
}

func Parse(data []byte) (*Lock, error) {
	v, err := strictjson.Decode(data)
	if err != nil {
		return nil, fmt.Errorf("lock: %w", err)
	}
	o, err := strictjson.Fields(v, "lock", []string{"schema", "schema_version", "app", "components", "features"}, nil)
	if err != nil {
		return nil, err
	}
	if version, ok := strictjson.Positive(o["schema_version"]); o["schema"] != Schema || !ok || version != 1 {
		return nil, fmt.Errorf("lock: unsupported schema")
	}
	l := &Lock{}
	if l.App, err = match(idPattern, o["app"], "app"); err != nil {
		return nil, err
	}
	if l.Components, err = each(o["components"], "components", parseComponent); err != nil {
		return nil, err
	}
	if err := checkComponents(l.Components); err != nil {
		return nil, err
	}
	l.Features, err = each(o["features"], "features", func(v any, where string) (Feature, error) {
		return parseFeature(v, where, l.Components)
	})
	if err != nil {
		return nil, err
	}
	if repeated(l.Features, func(f Feature) string { return f.ID }) {
		return nil, fmt.Errorf("features: repeated id")
	}
	return l, nil
}

func checkComponents(all []Component) error {
	owners := map[string]string{}
	for i, c := range all {
		for _, other := range all[:i] {
			if other.ID == c.ID && (other.Platform == c.Platform || other.Platform == Any || c.Platform == Any) {
				return fmt.Errorf("components: %s is defined twice for one platform", c.ID)
			}
		}
		if c.Kind == Model {
			key := strings.ToLower(c.Path)
			if owner, ok := owners[key]; ok && owner != c.ID {
				return fmt.Errorf("components: two models share %s", c.Path)
			}
			owners[key] = c.ID
		}
	}
	return nil
}

func parseFeature(v any, where string, all []Component) (f Feature, err error) {
	o, err := strictjson.Fields(v, where, []string{"id", "components"}, []string{"title"})
	if err != nil {
		return f, err
	}
	if f.ID, err = match(idPattern, o["id"], where+".id"); err != nil {
		return f, err
	}
	f.Components, err = each(o["components"], where+".components", func(v any, _ string) (string, error) {
		id, _ := v.(string)
		if !slices.ContainsFunc(all, func(c Component) bool { return c.ID == id }) {
			return "", fmt.Errorf("%s: names an undefined component", where)
		}
		return id, nil
	})
	if err == nil && repeated(f.Components, func(s string) string { return s }) {
		err = fmt.Errorf("%s: repeated component", where)
	}
	if title, given := o["title"]; given && err == nil {
		o, err := strictjson.Fields(title, where+".title", []string{"zh-CN", "en"}, nil)
		if err != nil {
			return f, err
		}
		f.Title = map[string]string{}
		for locale, v := range o {
			if f.Title[locale], err = text(v, where+".title."+locale); err != nil {
				return f, err
			}
		}
	}
	return f, err
}

func parseComponent(v any, where string) (c Component, err error) {
	raw, _ := v.(strictjson.Object)
	required := []string{"id", "version", "platform", "kind", "license", "files", "sources"}
	var optional []string
	switch raw["kind"] {
	case Model:
		required = append(required, "path")
	case Pack:
		required, optional = append(required, "format", "checks"), []string{"adopt", "unpacked_size"}
	default:
		return c, fmt.Errorf("%s: kind must be model or pack", where)
	}
	o, err := strictjson.Fields(v, where, required, optional)
	if err != nil {
		return c, err
	}
	c.Kind = o["kind"].(string)
	if c.ID, err = match(idPattern, o["id"], where+".id"); err != nil {
		return c, err
	}
	where += " (" + c.ID + ")"
	c.Platform, _ = o["platform"].(string)
	if c.Platform != Any && !slices.Contains(platforms, c.Platform) {
		return c, fmt.Errorf("%s.platform: unsupported", where)
	}
	if c.Version, err = text(o["version"], where+".version"); err != nil {
		return c, err
	}
	if c.License, err = text(o["license"], where+".license"); err != nil {
		return c, err
	}
	if c.Files, err = each(o["files"], where+".files", parseFile); err != nil {
		return c, err
	}
	if repeated(c.Files, func(f File) string { return strings.ToLower(f.Name) }) {
		return c, fmt.Errorf("%s.files: repeated name", where)
	}
	if c.Sources, err = each(o["sources"], where+".sources", parseSource); err != nil {
		return c, err
	}
	if len(c.Files) > 1 && slices.ContainsFunc(c.Sources, func(s Source) bool { return s.File != "" }) {
		return c, fmt.Errorf("%s.sources: a source that names one file cannot serve several", where)
	}
	if c.Kind == Model {
		if len(c.Files) != 1 {
			return c, fmt.Errorf("%s: a model is one file", where)
		}
		c.Path, err = relative(o["path"], where+".path")
		return c, err
	}
	c.Format, _ = o["format"].(string)
	if !slices.Contains(formats, c.Format) {
		return c, fmt.Errorf("%s.format: unsupported", where)
	}
	if c.Checks, err = each(o["checks"], where+".checks", relative); err != nil {
		return c, err
	}
	if size, given := o["unpacked_size"]; given {
		var ok bool
		if c.UnpackedSize, ok = strictjson.Positive(size); !ok {
			return c, fmt.Errorf("%s.unpacked_size: expected a positive whole number", where)
		}
	}
	if _, ok := o["adopt"]; ok {
		c.Adopt, err = each(o["adopt"], where+".adopt", parseReceipt)
	}
	return c, err
}

func parseFile(v any, where string) (f File, err error) {
	o, err := strictjson.Fields(v, where, []string{"name", "size", "sha256"}, nil)
	if err != nil {
		return f, err
	}
	if f.Name, err = match(namePattern, o["name"], where+".name"); err != nil {
		return f, err
	}
	if _, err = relative(f.Name, where+".name"); err != nil {
		return f, err
	}
	var ok bool
	if f.Size, ok = strictjson.Positive(o["size"]); !ok {
		return f, fmt.Errorf("%s.size: expected a positive whole number", where)
	}
	f.SHA256, err = match(sha256Pattern, o["sha256"], where+".sha256")
	return f, err
}

func parseReceipt(v any, where string) (r Receipt, err error) {
	o, err := strictjson.Fields(v, where, []string{"receipt", "field", "value"}, nil)
	if err != nil {
		return r, err
	}
	if r.Receipt, err = relative(o["receipt"], where+".receipt"); err != nil {
		return r, err
	}
	if r.Field, err = text(o["field"], where+".field"); err != nil {
		return r, err
	}
	r.Value, err = text(o["value"], where+".value")
	return r, err
}

func parseSource(v any, where string) (s Source, err error) {
	raw, _ := v.(strictjson.Object)
	s.Type, _ = raw["type"].(string)
	names, ok := sourceFields[s.Type]
	if !ok {
		return s, fmt.Errorf("%s: unknown source type", where)
	}
	o, err := strictjson.Fields(v, where, append([]string{"type"}, names...), nil)
	if err != nil {
		return s, err
	}
	targets := map[string]*string{"repo": &s.Repo, "revision": &s.Revision, "file": &s.File, "tag": &s.Tag, "base": &s.Base}
	for _, name := range names {
		value, err := text(o[name], where+"."+name)
		if err != nil {
			return s, err
		}
		if name != "base" && (!sourcePattern.MatchString(value) || strings.Contains(value, "..")) {
			return s, fmt.Errorf("%s.%s: invalid value %q", where, name, value)
		}
		*targets[name] = value
	}
	if s.Type == "url" {
		u, err := url.Parse(s.Base)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
			strings.ContainsAny(s.Base, "?#") || !strings.HasSuffix(u.Path, "/") {
			return s, fmt.Errorf("%s.base: expected an https folder address ending in /", where)
		}
	}
	// A branch name could change under a released app. ModelScope has its own commit
	// ids; the hash still decides.
	if s.Type == "huggingface" && !commitPattern.MatchString(s.Revision) {
		return s, fmt.Errorf("%s.revision: expected a commit id", where)
	}
	return s, nil
}

func each[T any](v any, where string, parse func(any, string) (T, error)) ([]T, error) {
	rows, ok := v.([]any)
	if !ok || len(rows) == 0 {
		return nil, fmt.Errorf("%s: expected a non-empty list", where)
	}
	out := make([]T, 0, len(rows))
	for i, row := range rows {
		item, err := parse(row, fmt.Sprintf("%s[%d]", where, i))
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, nil
}

func repeated[T any](rows []T, key func(T) string) bool {
	seen := map[string]bool{}
	for _, row := range rows {
		if seen[key(row)] {
			return true
		}
		seen[key(row)] = true
	}
	return false
}

func text(v any, where string) (string, error) {
	s, ok := v.(string)
	if !ok || strings.TrimSpace(s) == "" {
		return "", fmt.Errorf("%s: expected text", where)
	}
	return s, nil
}

func match(pattern *regexp.Regexp, v any, where string) (string, error) {
	s, ok := v.(string)
	if !ok || !pattern.MatchString(s) {
		return "", fmt.Errorf("%s: invalid value %q", where, fmt.Sprint(v))
	}
	return s, nil
}

// CheckPath accepts what a model's path in a lock may be.
func CheckPath(path string) error {
	_, err := relative(path, "path")
	return err
}

// relative checks a path below the install folder that is safe on both systems.
func relative(v any, where string) (string, error) {
	s, err := text(v, where)
	if err != nil {
		return "", err
	}
	bad := strings.ContainsAny(s, `\:*?"<>|`) || strings.ContainsFunc(s, func(r rune) bool { return r < 32 })
	for _, part := range strings.Split(s, "/") {
		bad = bad || part == "" || part == "." || part == ".." ||
			strings.HasSuffix(part, " ") || strings.HasSuffix(part, ".") || reserved.MatchString(part)
	}
	if bad {
		return "", fmt.Errorf("%s: unsafe path %q", where, s)
	}
	return s, nil
}
