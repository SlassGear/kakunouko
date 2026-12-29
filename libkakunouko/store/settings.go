package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
)

// Kinds of places a user can choose. Each is a list: the first receives what is new,
// all are read.
const (
	Models     = "models"
	Components = "components"
	Updates    = "updates"
)

var kinds = []string{Models, Components, Updates}

const markerName = ".slassgear-folder.json"

type place struct {
	Path string `json:"path"`
	// ID matches the marker in the folder. Without it an empty mount point would look
	// like a folder whose models are gone.
	ID string `json:"id,omitempty"`
	// untouched: the default folder before its first use.
	untouched bool
	// held: something was in this folder without a marker once, so when it is empty its
	// disk is not connected.
	held bool
}

func (p place) online() bool {
	if p.untouched {
		return true
	}
	if p.ID == "" {
		info, err := os.Stat(p.Path)
		return err == nil && info.IsDir() && !(p.held && empty(p.Path))
	}
	return readMarker(p.Path) == p.ID
}

// Mirrors the user insists on. One that is set replaces the built-in order.
type Mirrors struct {
	Models string `json:"models,omitempty"`
	Packs  string `json:"packs,omitempty"`
}

type settings struct {
	places  map[string][]place
	files   map[string]string // sha256 of a model: the file the user chose for it
	adopted map[string]string // folder name of a pack: older install used in its place
	mirrors Mirrors
	moving  map[string]moving // by kind; also after one that was ended early
	// bundles are places that were imported as they are, with the models that were in them.
	bundles map[string][]string
}

// moving is a move whose files may be in either folder.
type moving struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// chosen returns the file the user chose for a model, also when a move has taken it to
// the new folder without getting to the end.
func (v *settings) chosen(sha string) (string, bool) {
	path, ok := v.files[sha]
	if _, err := os.Lstat(path); !ok || err == nil {
		return path, ok
	}
	if m, going := v.moving[Models]; going && inside(m.From, path) {
		rel, _ := filepath.Rel(m.From, path)
		if _, err := os.Lstat(filepath.Join(m.To, rel)); err == nil {
			return filepath.Join(m.To, rel), true
		}
	}
	return path, true
}

// settle writes down where the chosen files are after a move.
func (v *settings) settle() {
	for sha := range v.files {
		v.files[sha], _ = v.chosen(sha)
	}
}

func (s *Store) file(name string) string { return filepath.Join(s.root, name) }

// readFields reads one of our own files. Older versions keep fields they do not know,
// because tools with different versions share these files.
func readFields(path string) (map[string]json.RawMessage, error) {
	fields := map[string]json.RawMessage{}
	data, err := osfs.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return fields, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, fault.New("store.damaged", map[string]any{"file": path}, "%s: %w", path, err)
	}
	version := 1
	if raw, ok := fields["schema_version"]; ok {
		if err := json.Unmarshal(raw, &version); err != nil {
			return nil, fault.New("store.damaged", map[string]any{"file": path}, "%s: %w", path, err)
		}
	}
	if version != 1 {
		return nil, fault.New("store.newer", map[string]any{"file": path}, "%s was written by a newer version", path)
	}
	return fields, nil
}

func (s *Store) settings() (*settings, error) {
	fields, err := readFields(s.file("settings.json"))
	if err != nil {
		return nil, err
	}
	out := &settings{places: map[string][]place{}, files: map[string]string{}, adopted: map[string]string{}, moving: map[string]moving{}, bundles: map[string][]string{}}
	read := func(name string, into any) {
		if raw, ok := fields[name]; ok && err == nil {
			if e := json.Unmarshal(raw, into); e != nil {
				err = fault.New("store.damaged", map[string]any{"file": s.file("settings.json")}, "%s: %w", name, e)
			}
		}
	}
	read("files", &out.files)
	read("adopted", &out.adopted)
	read("mirrors", &out.mirrors)
	read("moving", &out.moving)
	read("bundles", &out.bundles)
	var held []string
	read("held", &held)
	for _, kind := range kinds {
		var list []place
		read(kind, &list)
		if len(list) == 0 {
			list = []place{{Path: s.defaults(kind), untouched: true}}
		}
		for i, p := range list {
			list[i].held = p.ID == "" && slices.Contains(held, p.Path)
		}
		out.places[kind] = list
	}
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Store) defaults(kind string) string {
	if kind == Models {
		return s.defaultModels
	}
	return filepath.Join(s.root, kind)
}

// change edits the settings while no other process does.
func (s *Store) change(ctx context.Context, edit func(*settings) error) error {
	l, err := s.lock(ctx, "settings", true, nil)
	if err != nil {
		return err
	}
	defer l.Release()
	value, err := s.settings()
	if err != nil {
		return err
	}
	if err := edit(value); err != nil {
		return err
	}
	fields, err := readFields(s.file("settings.json"))
	if err != nil {
		return err
	}
	put := func(name string, v any) {
		raw, e := json.Marshal(v)
		err = errors.Join(err, e)
		fields[name] = raw
	}
	put("schema_version", 1)
	put("files", value.files)
	put("adopted", value.adopted)
	put("mirrors", value.mirrors)
	if delete(fields, "moving"); len(value.moving) > 0 {
		put("moving", value.moving)
	}
	for path := range value.bundles {
		if !slices.ContainsFunc(value.places[Models], func(p place) bool { return p.Path == path }) {
			delete(value.bundles, path)
		}
	}
	if delete(fields, "bundles"); len(value.bundles) > 0 {
		put("bundles", value.bundles)
	}
	held := []string{}
	for _, list := range value.places {
		for _, p := range list {
			if (p.held || p.news()) && p.ID == "" && !slices.Contains(held, p.Path) {
				held = append(held, p.Path)
			}
		}
	}
	if delete(fields, "held"); len(held) > 0 {
		slices.Sort(held)
		put("held", held)
	}
	for _, kind := range kinds {
		list := slices.DeleteFunc(slices.Clone(value.places[kind]), func(p place) bool { return p.untouched })
		put(kind, list)
	}
	if err != nil {
		return err
	}
	return osfs.WriteJSON(ctx, s.file("settings.json"), fields)
}

// news reports something in a folder without a marker that is not on record yet.
func (p place) news() bool {
	return p.ID == "" && !p.untouched && !p.held && holdsAny(p.Path)
}

// note keeps that on record while the disk is there.
func (s *Store) note(ctx context.Context) error {
	v, err := s.settings()
	if err != nil {
		return err
	}
	for _, list := range v.places {
		if slices.ContainsFunc(list, place.news) {
			return s.change(ctx, func(*settings) error { return nil })
		}
	}
	return nil
}

func holdsAny(folder string) bool {
	entries, err := os.ReadDir(folder)
	return err == nil && slices.ContainsFunc(entries, func(e os.DirEntry) bool { return !stray(e.Name()) })
}

func empty(folder string) bool {
	entries, err := os.ReadDir(folder)
	return err == nil && !slices.ContainsFunc(entries, func(e os.DirEntry) bool { return !stray(e.Name()) })
}

// stray names are left by systems in any folder, also in the mount point of a disk.
func stray(name string) bool {
	return strings.HasPrefix(name, ".") || slices.ContainsFunc([]string{"lost+found", "desktop.ini", "Thumbs.db", "System Volume Information", "$RECYCLE.BIN"},
		func(s string) bool { return strings.EqualFold(s, name) })
}

// bundle returns the key of an imported bundle, however its folder is written.
func (v *settings) bundle(folder string) (string, bool) {
	for path := range v.bundles {
		if same(path, folder) {
			return path, true
		}
	}
	return "", false
}

func (v *settings) forgetBundle(folder string) {
	if path, ok := v.bundle(folder); ok {
		delete(v.bundles, path)
	}
}

func readMarker(folder string) string {
	var m struct{ ID string }
	data, err := osfs.ReadFile(filepath.Join(folder, markerName))
	if err != nil || json.Unmarshal(data, &m) != nil {
		return ""
	}
	return m.ID
}

// prepare makes a folder ready to receive files and returns its marker.
func prepare(ctx context.Context, folder string) (place, error) {
	p := place{Path: folder}
	if err := osfs.MkdirAll(folder); err != nil {
		return p, notWritable(folder, err)
	}
	if p.ID = readMarker(folder); p.ID != "" {
		probe, err := os.CreateTemp(folder, ".slassgear-probe-")
		if err != nil {
			return p, notWritable(folder, err)
		}
		return p, errors.Join(probe.Close(), os.Remove(probe.Name()))
	}
	id := make([]byte, 16)
	rand.Read(id)
	p.ID = hex.EncodeToString(id)
	if err := osfs.WriteJSON(ctx, filepath.Join(folder, markerName), map[string]any{"schema_version": 1, "id": p.ID}); err != nil {
		if fault.Key(err) != "" {
			return p, err
		}
		return p, notWritable(folder, err)
	}
	return p, nil
}

func notWritable(folder string, err error) error {
	return fault.New("location.notWritable", map[string]any{"folder": folder}, "cannot write to %s: %w", folder, err)
}

// receiving returns the folder for new content of one kind. A folder whose disk is not
// connected is an error, never a reason to download everything again elsewhere.
func (s *Store) receiving(ctx context.Context, kind string) (string, error) {
	value, err := s.settings()
	if err != nil {
		return "", err
	}
	if !value.places[kind][0].untouched {
		return value.receives(kind)
	}
	// Prepared while no other tool changes the settings: two first users would each leave
	// a marker of their own.
	var folder string
	err = s.change(ctx, func(v *settings) (err error) {
		if v.places[kind][0].untouched {
			p, err := prepare(ctx, v.places[kind][0].Path)
			if err != nil {
				return err
			}
			v.places[kind] = []place{p}
		}
		folder, err = v.receives(kind)
		return err
	})
	return folder, err
}

func (v *settings) receives(kind string) (string, error) {
	first := v.places[kind][0]
	if !first.online() {
		return "", offline(first.Path)
	}
	return first.Path, nil
}

func offline(folder string) error {
	return fault.New("location.offline", map[string]any{"folder": folder}, "%s is not connected", folder)
}

type Location struct {
	Path      string `json:"path"`
	Connected bool   `json:"connected"`
	Free      *int64 `json:"free"` // nil when the system does not tell
	Default   bool   `json:"default"`
}

// Locations returns the folders of each kind. The first receives what is new.
func (s *Store) Locations() (map[string][]Location, error) {
	value, err := s.settings()
	if err != nil {
		return nil, err
	}
	out := map[string][]Location{}
	for kind, list := range value.places {
		for _, p := range list {
			l := Location{Path: p.Path, Connected: p.online(), Default: p.Path == s.defaults(kind)}
			if n, err := osfs.Free(p.Path); err == nil && l.Connected {
				l.Free = &n
			}
			out[kind] = append(out[kind], l)
		}
	}
	return out, nil
}

func (s *Store) checkFolder(kind, folder string) (string, error) {
	if !slices.Contains(kinds, kind) {
		return "", fmt.Errorf("unknown kind of location: %s", kind)
	}
	if !filepath.IsAbs(folder) {
		return "", fmt.Errorf("%s is not an absolute path", folder)
	}
	folder = filepath.Clean(folder)
	if kind == Components && s.platform == "windows-x64" && len(folder) > 100 {
		// Programs inside a pack may not handle paths above 260 characters.
		return "", fault.New("location.tooLong", map[string]any{"folder": folder, "limit": 100}, "%s is too long", folder)
	}
	if limit := osfs.MaxFile(folder); limit > 0 && kind == Models {
		for _, c := range s.components {
			if c.Kind == "model" && c.Size() > limit {
				return "", fault.New("location.fileTooLarge", map[string]any{"folder": folder, "limit": limit},
					"the file system of %s cannot hold files as large as %s", folder, c.ID)
			}
		}
	}
	return folder, nil
}

// SetLocation sends new content to folder. With keep, the folders used so far are still
// read; without it only folder is used.
func (s *Store) SetLocation(ctx context.Context, kind, folder string, keep bool, progress func(fetch.Progress)) error {
	folder, err := s.checkFolder(kind, folder)
	if err != nil {
		return err
	}
	value, err := s.settings()
	if err != nil {
		return err
	}
	if err := value.known(folder); err != nil {
		return err
	}
	if list := value.places[kind]; list[0].Path == folder && !list[0].untouched && list[0].ID != "" && (keep || len(list) == 1) {
		_, err := prepare(ctx, folder) // Tools set theirs at every start.
		return err
	}
	// Whoever downloads needs the folders used so far, so only taking one away waits.
	layout, err := s.soon(ctx, !keep, progress)
	if err != nil {
		return err
	}
	defer layout.Release()
	return s.change(ctx, func(v *settings) error {
		if err := v.known(folder); err != nil {
			return err
		}
		p, err := prepare(ctx, folder)
		if err != nil {
			return err
		}
		v.places[kind] = first(p, v.places[kind], keep)
		if kind == Models {
			v.forgetBundle(folder) // From now on it gets more.
		}
		return nil
	})
}

// known refuses a folder of ours whose disk is not connected: what is there now is an
// empty mount point on another disk.
func (v *settings) known(folder string) error {
	end := real(folder)
	for _, list := range v.places {
		for _, p := range list {
			if (p.ID != "" || p.held) && !p.online() && (inside(p.Path, folder) || inside(real(p.Path), end)) {
				return offline(p.Path)
			}
		}
	}
	return nil
}

// soon locks the folders for a change that takes a moment, which nobody expects to wait
// for a download or a move of another tool.
func (s *Store) soon(ctx context.Context, exclusive bool, progress func(fetch.Progress)) (*osfs.Lock, error) {
	short, cancel := context.WithTimeout(ctx, useWait)
	defer cancel()
	l, err := s.lock(short, "layout", exclusive, func() { fetch.NewMeter(progress, fetch.Progress{}).Stage("waiting", "") })
	if err != nil && ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
		return nil, fault.New("store.busy", nil, "another SlassGear tool is downloading, moving or removing files")
	}
	return l, err
}

// ReadLocation also looks for models in folder, which may be read-only. New ones go where
// they went.
func (s *Store) ReadLocation(ctx context.Context, kind, folder string, progress func(fetch.Progress)) error {
	folder, err := s.checkFolder(kind, folder)
	if err != nil {
		return err
	}
	if kind != Models {
		return fault.New("request.invalid", nil, "only models can be in a folder that is just read")
	}
	if info, err := os.Stat(folder); err != nil || !info.IsDir() {
		return offline(folder)
	}
	layout, err := s.soon(ctx, false, progress)
	if err != nil {
		return err
	}
	defer layout.Release()
	return s.alsoRead(ctx, folder, nil)
}

// alsoRead adds a model folder behind the others. bundle lists what is in it when it is an
// imported one, and is nil for a folder that may hold anything.
func (s *Store) alsoRead(ctx context.Context, folder string, bundle []string) error {
	return s.change(ctx, func(v *settings) error {
		n := slices.IndexFunc(v.places[Models], func(p place) bool { return same(p.Path, folder) })
		old, imported := v.bundle(folder)
		if n >= 0 && imported && bundle != nil {
			if p := &v.places[Models][n]; !p.online() { // Deleted and extracted again.
				now, err := prepare(ctx, folder)
				if err != nil {
					now.ID = ""
				}
				*p = place{Path: p.Path, ID: now.ID}
			}
		}
		if err := v.known(folder); err != nil {
			return err
		}
		if n >= 0 {
			if delete(v.bundles, old); imported && bundle != nil {
				v.bundles[v.places[Models][n].Path] = bundle
			}
			return nil
		}
		for i := range v.places[Models] {
			if _, err := os.Stat(v.places[Models][i].Path); err == nil {
				v.places[Models][i].untouched = false
			}
		}
		p, err := prepare(ctx, folder)
		if err != nil {
			p = place{Path: folder} // It may be read-only.
		}
		if v.places[Models][0].untouched {
			first, err := prepare(ctx, v.places[Models][0].Path)
			if err != nil {
				return err
			}
			v.places[Models][0] = first
		}
		v.places[Models] = append(v.places[Models], p)
		if bundle != nil {
			v.bundles[p.Path] = bundle
		}
		return nil
	})
}

// first puts p in front of the others.
func first(p place, list []place, keep bool) []place {
	out := []place{p}
	if keep {
		for _, old := range list {
			// An unused default holds nothing, unless other programs put models there.
			if _, err := os.Stat(old.Path); old.untouched && err != nil {
				continue
			}
			old.untouched = false
			if !same(old.Path, p.Path) {
				out = append(out, old)
			}
		}
	}
	return out
}

func same(a, b string) bool {
	if filepath.Clean(a) == filepath.Clean(b) {
		return true
	}
	x, err := os.Stat(a)
	if err != nil {
		return false
	}
	y, err := os.Stat(b)
	return err == nil && os.SameFile(x, y)
}

// ChooseFile uses an existing file for one model, or forgets the choice when path is "".
func (s *Store) ChooseFile(ctx context.Context, id, path string) error {
	c, err := s.component(id)
	if err != nil {
		return err
	}
	if c.Kind != "model" {
		return fmt.Errorf("%s is not a model", id)
	}
	if path != "" {
		if !filepath.IsAbs(path) {
			return fmt.Errorf("%s is not an absolute path", path)
		}
		info, err := os.Stat(path)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Size() != c.Size() {
			return fault.New("file.wrong", map[string]any{"path": path}, "%s is not %s", path, id)
		}
	}
	return s.change(ctx, func(v *settings) error {
		delete(v.files, c.Files[0].SHA256)
		if path != "" {
			v.files[c.Files[0].SHA256] = path
		}
		return nil
	})
}

func (s *Store) Mirrors() (Mirrors, error) {
	v, err := s.settings()
	if err != nil {
		return Mirrors{}, err
	}
	return v.mirrors, nil
}

func (s *Store) SetMirrors(ctx context.Context, m Mirrors) error {
	for _, address := range []*string{&m.Models, &m.Packs} {
		if *address == "" {
			continue
		}
		u, err := url.Parse(strings.TrimSpace(*address))
		if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
			(u.Scheme != "https" && !(u.Scheme == "http" && loopback(u.Hostname()))) {
			return fault.New("mirror.invalid", map[string]any{"address": *address},
				"use an https:// address without credentials, query or fragment")
		}
		*address = strings.TrimRight(u.String(), "/") + "/"
	}
	return s.change(ctx, func(v *settings) error { v.mirrors = m; return nil })
}

// A server on this computer needs no certificate.
func loopback(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}
