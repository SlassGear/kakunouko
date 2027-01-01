// Package store keeps the packs and models that SlassGear tools share on one computer.
//
// Tools ship different versions of this package and use the same folders at the same
// time, so what it writes may only be extended, never changed.
package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

const receiptName, filesName = ".slassgear-pack.json", ".slassgear-files.json"

type Options struct {
	Root string // "" for the usual place
	Lock *lock.Lock
	// Version of the app. "" for a visitor such as the command line, which does not
	// change what the app is known to use.
	Version  string
	LockPath string // where Lock was read from
	Path     string // of the app's program, for the launcher; may be ""
	Fetcher  *fetch.Fetcher
	// Models is the default model folder, "" for ~/Models/shared.
	Models string
}

type Store struct {
	root, defaultModels, platform string
	app                           *lock.Lock
	components                    []lock.Component // for this platform
	fetcher                       *fetch.Fetcher

	// Held for writing while files are taken away, and only for moments by everyone else:
	// what takes long relies on the locks between processes.
	mu  sync.RWMutex
	use *osfs.Lock
}

func Platform() (string, error) {
	if runtime.GOARCH == "amd64" && (runtime.GOOS == "windows" || runtime.GOOS == "linux") {
		return runtime.GOOS + "-x64", nil
	}
	return "", fault.New("platform.unsupported", nil, "%s/%s is not supported", runtime.GOOS, runtime.GOARCH)
}

// DefaultRoot is the fixed place for settings. Everything large can be moved elsewhere.
func DefaultRoot() (string, error) {
	if v := os.Getenv("SLASSGEAR_HOME"); v != "" {
		return filepath.Abs(v)
	}
	if runtime.GOOS == "windows" {
		if v := os.Getenv("LOCALAPPDATA"); v != "" {
			return filepath.Join(v, "SlassGear"), nil
		}
		return "", errors.New("LOCALAPPDATA is not set")
	}
	if v := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(v) {
		return filepath.Join(v, "slassgear"), nil
	}
	home, err := os.UserHomeDir()
	return filepath.Join(home, ".local", "share", "slassgear"), err
}

func Open(ctx context.Context, o Options) (*Store, error) {
	platform, err := Platform()
	if err != nil {
		return nil, err
	}
	s := &Store{root: o.Root, defaultModels: o.Models, platform: platform, app: o.Lock, fetcher: o.Fetcher}
	if s.root == "" {
		if s.root, err = DefaultRoot(); err != nil {
			return nil, err
		}
	}
	if s.defaultModels == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		s.defaultModels = filepath.Join(home, "Models", "shared")
	}
	for _, c := range o.Lock.Components {
		if c.Platform == platform || c.Platform == lock.Any {
			s.components = append(s.components, c)
		}
	}
	short, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if s.use, err = s.lock(short, "use", false, nil); err != nil {
		if ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
			err = fault.New("store.busy", nil, "another SlassGear tool is moving or removing files")
		}
		return nil, err
	}
	if o.Version != "" {
		if err := s.register(ctx, o); err != nil {
			s.Close()
			return nil, err
		}
	}
	s.note(ctx) // Whatever is wrong with the settings shows when they are needed.
	return s, nil
}

func (s *Store) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.use.Release()
}

func (s *Store) lock(ctx context.Context, name string, exclusive bool, waiting func()) (*osfs.Lock, error) {
	return osfs.WaitLock(ctx, filepath.Join(s.root, "locks", name+".lock"), exclusive, waiting)
}

// need names one component by content, for the list of what each app uses.
func need(c lock.Component) string {
	if c.Kind == lock.Pack {
		return c.Folder()
	}
	return "sha256:" + c.Files[0].SHA256
}

type appVersion struct {
	Version string   `json:"version"`
	Needs   []string `json:"needs"`
}

// register tells the other tools what this one uses, for its current and its previous
// version, so that going back stays possible.
func (s *Store) register(ctx context.Context, o Options) error {
	l, err := s.lock(ctx, "apps", true, nil)
	if err != nil {
		return err
	}
	defer l.Release()
	path := s.file(filepath.Join("apps", s.app.App+".json"))
	fields, err := readFields(path)
	if err != nil {
		return err
	}
	var versions []appVersion
	if raw, ok := fields["versions"]; ok {
		if err := json.Unmarshal(raw, &versions); err != nil {
			return fault.New("store.damaged", map[string]any{"file": path}, "%s: %w", path, err)
		}
	}
	now := appVersion{Version: o.Version, Needs: []string{}}
	for _, c := range s.components {
		now.Needs = append(now.Needs, need(c))
	}
	if raw, ok := fields["path"]; ok && o.Path == "" {
		// A command line of the same tool does not know where the app is.
		if err := json.Unmarshal(raw, &o.Path); err != nil {
			return fault.New("store.damaged", map[string]any{"file": path}, "%s: %w", path, err)
		}
		if o.Path != "" && gone(o.Path) {
			o.Path = ""
		}
	}
	versions = slices.DeleteFunc(versions, func(v appVersion) bool { return v.Version == now.Version })
	versions = append([]appVersion{now}, versions...)
	versions = versions[:min(len(versions), 2)]
	for name, v := range map[string]any{"schema_version": 1, "app": s.app.App, "path": o.Path, "lock": o.LockPath, "versions": versions} {
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		fields[name] = raw
	}
	return osfs.WriteJSON(ctx, path, fields)
}

// AppLock returns the lock file of a tool that ran on this computer.
func AppLock(root, app string) (string, error) {
	fields, err := readFields(filepath.Join(root, "apps", filepath.Base(app)+".json"))
	if err != nil {
		return "", err
	}
	var path string
	if raw, ok := fields["lock"]; ok {
		err = json.Unmarshal(raw, &path)
	}
	if err == nil && path == "" {
		err = fault.New("app.unknown", map[string]any{"app": app}, "%s has not run on this computer yet", app)
	}
	return path, err
}

func (s *Store) component(id string) (lock.Component, error) {
	for _, c := range s.components {
		if c.ID == id {
			return c, nil
		}
	}
	return lock.Component{}, fmt.Errorf("unknown component: %s", id)
}

type State string

const (
	Ready   State = "ready"
	Missing State = "missing"
	Partial State = "partial" // some of it is downloaded
	// Unverified: a file of the right size that was never hashed here, e.g. put there by hand.
	Unverified State = "unverified"
	Damaged    State = "damaged"
	Offline    State = "offline" // it may be on a disk that is not connected
)

type Status struct {
	ID       string `json:"id"`
	Version  string `json:"version"`
	Kind     string `json:"kind"`
	State    State  `json:"state"`
	Path     string `json:"path,omitempty"`
	Size     int64  `json:"size"`
	Download int64  `json:"download_bytes"`
	// Disk is the space an install needs, with what a pack unpacks to.
	Disk int64 `json:"disk_bytes"`
	// Chosen: the user named a file for it, which may be gone.
	Chosen bool `json:"chosen,omitempty"`
}

// Status is quick: it compares sizes and receipts and never hashes gigabytes.
func (s *Store) Status(feature string) ([]Status, error) {
	list, err := s.app.Select(feature, s.platform)
	if err != nil {
		return nil, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, err := s.view()
	if err != nil {
		return nil, err
	}
	out := []Status{}
	for _, c := range list {
		out = append(out, v.status(c))
	}
	return out, nil
}

// Path returns where a ready component is. Apps must not write into packs.
func (s *Store) Path(id string) (string, error) {
	c, err := s.component(id)
	if err != nil {
		return "", err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, err := s.view()
	if err != nil {
		return "", err
	}
	if st := v.status(c); st.State == Ready {
		return st.Path, nil
	} else {
		return "", fault.New("component.notReady", map[string]any{"component": id, "state": st.State}, "%s is %s", id, st.State)
	}
}

// view is one look at the settings and receipts.
type view struct {
	*settings
	verified map[string]verified
}

func (s *Store) view() (*view, error) {
	value, err := s.settings()
	if err != nil {
		return nil, err
	}
	known, err := s.verified()
	if err != nil {
		return nil, err
	}
	return &view{value, known}, nil
}

func (v *view) status(c lock.Component) Status {
	st := Status{ID: c.ID, Version: c.Version, Kind: c.Kind, Size: c.Size()}
	if c.Kind == lock.Model {
		_, st.Chosen = v.files[c.Files[0].SHA256]
		st.State, st.Path = v.model(c)
	} else {
		st.State, st.Path = v.pack(c)
	}
	if st.State != Missing && st.State != Damaged {
		return st
	}
	st.Download = st.Size
	if first := v.places[kindOf(c)][0]; first.online() {
		for _, f := range c.Files {
			path := downloadPath(first.Path, c, f)
			for _, p := range []string{path, fetch.PartOf(path)} {
				if p == path && c.Kind == lock.Model {
					continue // The damaged file itself saves no download.
				}
				if info, err := os.Stat(p); err == nil {
					st.Download -= min(info.Size(), f.Size)
				}
			}
		}
	}
	if st.State == Missing && st.Download < st.Size {
		st.State = Partial
	}
	st.Disk = st.Download
	if c.Kind == lock.Pack {
		st.Disk += unpackedSize(c)
	}
	return st
}

func kindOf(c lock.Component) string {
	if c.Kind == lock.Model {
		return Models
	}
	return Components
}

func downloadPath(folder string, c lock.Component, f lock.File) string {
	if c.Kind == lock.Model {
		return filepath.Join(folder, filepath.FromSlash(c.Path))
	}
	return filepath.Join(folder, ".downloads", c.Digest()[:16], f.Name)
}

func (v *view) model(c lock.Component) (State, string) {
	f := c.Files[0]
	paths := []string{}
	if chosen, ok := v.chosen(f.SHA256); ok {
		paths = append(paths, chosen)
	}
	for _, p := range v.places[Models] {
		if p.online() {
			paths = append(paths, downloadPath(p.Path, c, f))
		}
	}
	best, where := Missing, ""
	if v.away(c) != "" {
		best = Offline
	}
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			continue
		}
		known, ok := v.verified[path]
		switch {
		case !info.Mode().IsRegular() || info.Size() != f.Size:
			if best != Unverified {
				best, where = Damaged, path
			}
		case ok && known.matches(info) && known.SHA256 == f.SHA256:
			return Ready, path
		default:
			best, where = Unverified, path
		}
	}
	return best, where
}

// away returns what is not connected and may hold a component, "" for nothing.
func (v *view) away(c lock.Component) string {
	for i, p := range v.places[kindOf(c)] {
		if c.Kind == lock.Pack {
			if !p.online() {
				return p.Path
			}
			continue
		}
		used := v.verified[downloadPath(p.Path, c, c.Files[0])].SHA256 == c.Files[0].SHA256
		var content []string
		key, bundle := v.bundle(p.Path)
		if bundle {
			content = v.bundles[key]
		}
		// Without a marker, an empty mount point looks like the folder itself.
		if p.online() && !((used || len(content) > 0) && p.ID == "" && !p.untouched && empty(p.Path)) {
			continue
		}
		// It may hold models that nobody checked yet. Only of a bundle is it known what was
		// in it, so nothing else has to wait for that.
		if i == 0 || !bundle || used || slices.Contains(content, c.Path) {
			return p.Path
		}
	}
	if c.Kind == lock.Model {
		if chosen, ok := v.chosen(c.Files[0].SHA256); ok && absent(chosen) {
			return chosen
		}
	}
	return ""
}

// absent tells a file on a disk that is not connected from one that was deleted: then its
// folder is still there.
func absent(file string) bool {
	_, err := os.Stat(file)
	if err == nil {
		return false
	}
	_, folder := os.Stat(filepath.Dir(file))
	return !errors.Is(err, os.ErrNotExist) || folder != nil || awayDisk(file)
}

// pack prefers a copy of ours: beside an older install there is one only when that was
// damaged, and its tool offers it again at every start.
func (v *view) pack(c lock.Component) (State, string) {
	state, folder := v.ours(c)
	if old, ok := v.adopted[c.Folder()]; ok && state != Ready && adoptable(c, old) {
		return Ready, old
	}
	return state, folder
}

func (v *view) ours(c lock.Component) (State, string) {
	best, where := Missing, ""
	for _, p := range v.places[Components] {
		if !p.online() {
			if best == Missing {
				best = Offline
			}
			continue
		}
		folder := filepath.Join(p.Path, c.Folder())
		if _, err := os.Stat(folder); err != nil {
			continue
		}
		var receipt struct{ Digest string }
		data, err := os.ReadFile(filepath.Join(folder, receiptName))
		if err == nil && json.Unmarshal(data, &receipt) == nil && receipt.Digest == c.Digest() && complete(c, folder) {
			return Ready, folder
		}
		if err != nil && !exists(filepath.Join(folder, filesName)) {
			continue // Cleaned, with files of others left in it.
		}
		best, where = Damaged, folder
	}
	return best, where
}

func complete(c lock.Component, folder string) bool {
	return !slices.ContainsFunc(c.Checks, func(name string) bool {
		info, err := os.Stat(filepath.Join(folder, filepath.FromSlash(name)))
		return err != nil || !info.Mode().IsRegular()
	})
}

func adoptable(c lock.Component, folder string) bool {
	return complete(c, folder) && slices.ContainsFunc(c.Adopt, func(r lock.Receipt) bool {
		var fields map[string]any
		data, err := os.ReadFile(filepath.Join(folder, filepath.FromSlash(r.Receipt)))
		return err == nil && json.Unmarshal(data, &fields) == nil && fields[r.Field] == r.Value
	})
}

// Adopt uses an older install of the same content where it is. It returns false when
// folder holds something else.
func (s *Store) Adopt(ctx context.Context, id, folder string) (bool, error) {
	c, err := s.component(id)
	if err != nil {
		return false, err
	}
	folder, err = filepath.Abs(folder)
	if err != nil || c.Kind != lock.Pack || !adoptable(c, folder) {
		return false, err
	}
	return true, s.change(ctx, func(v *settings) error { v.adopted[c.Folder()] = folder; return nil })
}

// verified is the proof that a file was hashed: it holds while size and time stay.
type verified struct {
	Size      int64  `json:"size"`
	Modified  int64  `json:"modified_ns"`
	SHA256    string `json:"sha256"`
	Installed bool   `json:"installed"` // by us, not put there by the user
}

func (k verified) matches(info os.FileInfo) bool {
	return k.Size == info.Size() && k.Modified == info.ModTime().UnixNano()
}

func (s *Store) verified() (map[string]verified, error) {
	fields, err := readFields(s.file("verified.json"))
	if err != nil {
		return nil, err
	}
	known := map[string]verified{}
	if raw, ok := fields["files"]; ok {
		if err := json.Unmarshal(raw, &known); err != nil {
			return nil, fault.New("store.damaged", map[string]any{"file": s.file("verified.json")}, "%w", err)
		}
	}
	return known, nil
}

func (s *Store) changeVerified(ctx context.Context, edit func(map[string]verified) error) error {
	l, err := s.lock(ctx, "verified", true, nil)
	if err != nil {
		return err
	}
	defer l.Release()
	known, err := s.verified()
	if err != nil {
		return err
	}
	if err := edit(known); err != nil {
		return err
	}
	return osfs.WriteJSON(ctx, s.file("verified.json"), map[string]any{"schema_version": 1, "files": known})
}

func (s *Store) record(ctx context.Context, path, sha string, installed bool) error {
	return s.changeVerified(ctx, func(known map[string]verified) error {
		info, err := os.Stat(path)
		if err != nil {
			return err
		}
		known[path] = verified{info.Size(), info.ModTime().UnixNano(), sha, installed}
		return nil
	})
}
