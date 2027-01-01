package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// An offline bundle is a folder with the files of packs side by side and models laid out
// like a model folder below models/. Nothing in it is trusted: the app's lock says what
// each file must be. So its list is only for people, and bundles that the tools made
// before this package work as well.

const bundleModels = "models"

func bundlePath(folder string, c lock.Component, f lock.File) string {
	if c.Kind == lock.Model {
		return filepath.Join(folder, bundleModels, filepath.FromSlash(c.Path))
	}
	return filepath.Join(folder, f.Name)
}

type BundleItem struct {
	ID       string       `json:"id"`
	Kind     string       `json:"kind"`
	Size     int64        `json:"size"`
	Included bool         `json:"included"`
	Present  bool         `json:"present"` // on this computer already
	Issue    *fault.Error `json:"issue,omitempty"`
}

type BundleReport struct {
	Folder string       `json:"folder"`
	Items  []BundleItem `json:"items"`
	Ready  bool         `json:"ready"`
	// Missing are components that neither the bundle nor this computer has.
	Missing     []string `json:"missing"`
	ModelFolder string   `json:"model_folder"`
	PackFolder  string   `json:"pack_folder"`
	CopyBytes   int64    `json:"copy_bytes"` // models, for the import that copies
	Free        *int64   `json:"free"`       // in the model folder
}

func bundleFolder(path string) (string, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fault.New("bundle.notFound", map[string]any{"path": path}, "%w", err)
	}
	if !info.IsDir() {
		path = filepath.Dir(path) // The list of the bundle was chosen.
	}
	return path, nil
}

// InspectBundle compares sizes only; importing hashes. path is the bundle's folder or
// the list inside it.
func (s *Store) InspectBundle(path string) (*BundleReport, error) {
	folder, err := bundleFolder(path)
	if err != nil {
		return nil, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, err := s.view()
	if err != nil {
		return nil, err
	}
	r := &BundleReport{Folder: folder, Ready: true, Missing: []string{},
		ModelFolder: v.places[Models][0].Path, PackFolder: v.places[Components][0].Path}
	if n, err := osfs.Free(r.ModelFolder); err == nil {
		r.Free = &n
	}
	included := false
	for _, c := range s.components {
		item := BundleItem{ID: c.ID, Kind: c.Kind, Size: c.Size()}
		state := v.status(c).State
		item.Present = state == Ready || state == Unverified
		for _, f := range c.Files {
			info, err := os.Stat(bundlePath(folder, c, f))
			switch {
			case errors.Is(err, os.ErrNotExist):
				if item.Issue == nil {
					item.Issue = fault.New("bundle.fileMissing", map[string]any{"file": f.Name}, "%s is not in the bundle", f.Name)
				}
				continue
			case err != nil:
				return nil, err
			case !info.Mode().IsRegular() || info.Size() != f.Size:
				item.Issue = fault.New("bundle.otherVersion", map[string]any{"file": f.Name}, "%s is not the file this version needs", f.Name)
			}
			item.Included = true
		}
		if !item.Included {
			item.Issue = nil
			if !item.Present {
				r.Missing = append(r.Missing, c.ID)
			}
		}
		included = included || item.Included
		if item.Issue != nil && !item.Present {
			r.Ready = false
		}
		if item.Included && !item.Present && c.Kind == lock.Model {
			r.CopyBytes += c.Size()
		}
		r.Items = append(r.Items, item)
	}
	if !included {
		return nil, fault.New("bundle.empty", map[string]any{"folder": folder}, "%s holds nothing that %s uses", folder, s.app.App)
	}
	return r, nil
}

type ImportOptions struct {
	// Reference uses the models where they are instead of copying them.
	Reference bool
	// ModelFolder is the one the user agreed to, "" for any.
	ModelFolder string
	Progress    func(fetch.Progress)
}

// ImportBundle installs what is missing from a bundle. The bundle stays as it is.
func (s *Store) ImportBundle(ctx context.Context, path string, o ImportOptions) error {
	report, err := s.InspectBundle(path)
	if err != nil {
		return err
	}
	if o.ModelFolder != "" && !o.Reference && !same(o.ModelFolder, report.ModelFolder) && filepath.Clean(o.ModelFolder) != report.ModelFolder {
		return fault.New("location.changed", map[string]any{"folder": report.ModelFolder}, "the model folder changed to %s", report.ModelFolder)
	}
	todo := []lock.Component{}
	for i, item := range report.Items {
		if !item.Included || item.Present {
			continue
		}
		if item.Issue != nil {
			return item.Issue
		}
		todo = append(todo, s.components[i])
	}
	if !o.Reference {
		if err := osfs.NeedSpace(report.ModelFolder, report.CopyBytes); err != nil {
			return err
		}
	}
	job := &install{s, InstallOptions{Progress: o.Progress}, 0, len(todo)}
	layout, err := s.lock(ctx, "layout", false, func() { job.meter(lock.Component{}, 0).Stage("waiting", "") })
	if err != nil {
		return err
	}
	referenced := false
	err = func() error {
		defer layout.Release()
		for _, c := range todo {
			job.step++
			if err := job.fromBundle(ctx, c, report.Folder, o.Reference); err != nil {
				return err
			}
			referenced = referenced || o.Reference && c.Kind == lock.Model
		}
		return nil
	}()
	if err != nil || !referenced {
		return err
	}
	// Last, when every part of the bundle has proved good. New downloads go where they went.
	folder := filepath.Join(report.Folder, bundleModels)
	content, err := bundled(folder)
	if err != nil {
		return err
	}
	return s.alsoRead(ctx, folder, content)
}

// bundled lists the models of a bundle, also those that this app does not know.
func bundled(folder string) ([]string, error) {
	out := []string{}
	base := real(folder)
	err := filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || d.Name() == markerName {
			return err
		}
		name, err := filepath.Rel(base, path)
		out = append(out, filepath.ToSlash(name))
		return err
	})
	return out, err
}

func (i *install) fromBundle(ctx context.Context, c lock.Component, folder string, reference bool) error {
	l, err := i.lock(ctx, "component-"+c.Digest()[:32], true, func() { i.meter(c, 0).Stage("waiting", "") })
	if err != nil {
		return err
	}
	defer l.Release()
	v, err := i.view()
	if err != nil {
		return err
	}
	v.tidy(ctx, c)
	if st := v.status(c).State; st == Ready || st == Unverified {
		return nil // Another tool was faster.
	}
	m := i.meter(c, c.Size())
	if c.Kind == lock.Model {
		f, source := c.Files[0], bundlePath(folder, c, c.Files[0])
		if reference {
			m.Stage("verify", f.Name)
			if err := damagedFile(fetch.Verify(ctx, source, f, m), source); err != nil {
				return err
			}
			return i.record(ctx, source, f.SHA256, false)
		}
		if st := v.status(c); st.State == Damaged {
			return fault.New("file.wrong", map[string]any{"path": st.Path, "component": c.ID}, "%s is not the pinned version of %s", st.Path, c.ID)
		}
		target, err := i.receiving(ctx, Models)
		if err != nil {
			return err
		}
		path := downloadPath(target, c, f)
		m.Stage("copy", f.Name)
		if err := copyPinned(ctx, source, path, f, m); err != nil {
			return osfs.WriteError(target, err)
		}
		return i.record(ctx, path, f.SHA256, true)
	}
	parts := []string{}
	for _, f := range c.Files {
		path := bundlePath(folder, c, f)
		m.Stage("verify", f.Name)
		if err := damagedFile(fetch.Verify(ctx, path, f, m), path); err != nil {
			return err
		}
		parts = append(parts, path)
	}
	target, err := i.receiving(ctx, Components)
	if err != nil {
		return err
	}
	if err := osfs.NeedSpace(target, unpackedSize(c)); err != nil {
		return err
	}
	return i.unpack(ctx, c, parts, target, "")
}

func damagedFile(err error, path string) error {
	if fetch.WrongContent(err) {
		return fault.New("bundle.damaged", map[string]any{"file": filepath.Base(path)}, "%s was damaged on the way", path)
	}
	return err
}

// copyPinned copies one file and keeps it only when every byte is right.
func copyPinned(ctx context.Context, from, to string, f lock.File, m *fetch.Meter) error {
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	// Not .part: an unfinished download there is still good.
	working := to + ".copying"
	dropPart(ctx, from, working) // Of a copy that was killed.
	working = osfs.FreeName(working, "")
	out, err := os.OpenFile(working, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer os.Remove(working)
	_, err = io.CopyBuffer(io.MultiWriter(out, m), osfs.Reader(ctx, in), make([]byte, 4<<20))
	if err = errors.Join(err, out.Sync(), out.Close()); err != nil {
		return err
	}
	if err := damagedFile(fetch.Verify(ctx, working, f, nil), from); err != nil {
		return err
	}
	if _, err := os.Lstat(to); err == nil {
		return fmt.Errorf("%s appeared during the copy", to)
	}
	if err := osfs.WhenAllowed(ctx, filepath.Dir(to), func() error { return os.Rename(working, to) }); err != nil {
		return err
	}
	dropPart(ctx, to, fetch.PartOf(to))
	return nil
}

// dropPart removes the beginning of a file that is whole elsewhere. Anything else under
// that name is not from us.
func dropPart(ctx context.Context, whole, part string) {
	if info, err := os.Lstat(part); err != nil || !info.Mode().IsRegular() {
		return
	}
	if ok, err := fetch.StartsWith(ctx, whole, part, nil); ok && err == nil {
		os.Remove(part)
	}
}

type CreateOptions struct {
	Features []string // none for all
	Platform string   // "" for this one
	Version  string   // of the app
	Progress func(fetch.Progress)
}

// CreateBundle writes a bundle to folder and returns its list. Models that are here are
// copied, everything else is downloaded. It can be stopped and run again.
func (s *Store) CreateBundle(ctx context.Context, folder string, o CreateOptions) (string, error) {
	if o.Platform == "" {
		o.Platform = s.platform
	}
	if len(o.Features) == 0 {
		for _, f := range s.app.Features {
			o.Features = append(o.Features, f.ID)
		}
	}
	var list []lock.Component
	for _, feature := range o.Features {
		found, err := s.app.Select(feature, o.Platform)
		if err != nil {
			return "", err
		}
		for _, c := range found {
			if !slices.ContainsFunc(list, func(other lock.Component) bool { return other.ID == c.ID }) {
				list = append(list, c)
			}
		}
	}
	folder, err := filepath.Abs(folder)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return "", err
	}
	name := fmt.Sprintf("%s-offline-%s-%s.json", s.app.App, o.Version, o.Platform)
	if o.Version == "" {
		name = fmt.Sprintf("%s-offline-%s.json", s.app.App, o.Platform)
	}
	out := bundleList{Schema: "slassgear.bundle", SchemaVersion: 1, App: s.app.App, Version: o.Version, Platform: o.Platform}
	for _, c := range list {
		for _, f := range c.Files {
			rel, err := filepath.Rel(folder, bundlePath(folder, c, f))
			if err != nil {
				return "", err
			}
			out.Files = append(out.Files, bundleFile{c.ID, filepath.ToSlash(rel), f.Size, f.SHA256})
		}
	}
	path, sums := filepath.Join(folder, name), filepath.Join(folder, sumsName)
	if err := out.apart(path, sums); err != nil { // Before a long download.
		return "", err
	}
	job := &install{s, InstallOptions{Progress: o.Progress}, 0, len(list)}
	for _, c := range list {
		job.step++
		m := job.meter(c, c.Size())
		for _, f := range c.Files {
			if err := job.gather(ctx, c, f, bundlePath(folder, c, f), m); err != nil {
				return "", osfs.WriteError(folder, err)
			}
		}
	}
	if err := out.apart(path, sums); err != nil {
		return "", err
	}
	if err := os.WriteFile(sums, []byte(out.sums()), 0o644); err != nil {
		return "", err
	}
	return path, osfs.WriteJSON(ctx, path, out)
}

const sumsName = "SHA256SUMS.txt"

type bundleFile struct {
	Component string `json:"component"`
	Path      string `json:"path"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
}

type bundleList struct {
	Schema        string       `json:"schema"`
	SchemaVersion int          `json:"schema_version"`
	App           string       `json:"app"`
	Version       string       `json:"version"`
	Platform      string       `json:"platform"`
	Files         []bundleFile `json:"files"`
}

func (b bundleList) sums() string {
	var out strings.Builder
	for _, f := range b.Files {
		fmt.Fprintf(&out, "%s  %s\n", f.SHA256, f.Path)
	}
	return out.String()
}

func readBundleList(path string) (b bundleList, ok bool) {
	data, err := os.ReadFile(path)
	return b, err == nil && json.Unmarshal(data, &b) == nil && b.Schema == "slassgear.bundle"
}

// apart refuses to overwrite a list or sums that are not those of a bundle.
func (b bundleList) apart(list, sums string) error {
	if _, ok := readBundleList(list); !ok && exists(list) {
		return conflict(list)
	}
	now, err := os.ReadFile(sums)
	if errors.Is(err, fs.ErrNotExist) && !exists(sums) || err == nil && strings.HasPrefix(b.sums(), string(now)) {
		return nil
	}
	entries, _ := os.ReadDir(filepath.Dir(sums))
	if err != nil || !slices.ContainsFunc(entries, func(e fs.DirEntry) bool {
		if filepath.Ext(e.Name()) != ".json" {
			return false
		}
		old, ok := readBundleList(filepath.Join(filepath.Dir(sums), e.Name()))
		return ok && old.sums() == string(now)
	}) {
		return conflict(sums)
	}
	return nil
}

func (i *install) gather(ctx context.Context, c lock.Component, f lock.File, path string, m *fetch.Meter) error {
	if _, err := os.Stat(path); err == nil {
		m.Stage("verify", f.Name)
		err := fetch.Verify(ctx, path, f, m)
		if fetch.WrongContent(err) {
			return fault.New("move.conflict", map[string]any{"path": path}, "%s already holds something else", path)
		}
		return err
	}
	v, err := i.view()
	if err != nil {
		return err
	}
	if st := v.status(c); c.Kind == lock.Model && st.State == Ready {
		if err := osfs.NeedSpace(filepath.Dir(path), f.Size); err != nil {
			return err
		}
		m.Stage("copy", f.Name)
		return copyPinned(ctx, st.Path, path, f, m)
	}
	return i.fetcher.File(ctx, i.urls(c, f, v.mirrors), path, f, m)
}

// Usage is one thing on disk and who needs it.
type Usage struct {
	Path      string   `json:"path"`
	Kind      string   `json:"kind"`
	Component string   `json:"component"`
	Size      int64    `json:"size"`
	Apps      []string `json:"apps"` // that need it in their current or previous version
	// Removable: installed by us, and no tool on this computer needs it.
	Removable bool `json:"removable"`
	need      string
}

// Usage lists packs and known models in all connected folders. locks are component locks
// of installed tools that may not have run yet, so nothing else says what they need.
func (s *Store) Usage(locks ...string) ([]Usage, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.usage(locks)
}

func (s *Store) usage(locks []string) ([]Usage, error) {
	v, err := s.view()
	if err != nil {
		return nil, err
	}
	users, err := s.users(locks)
	if err != nil {
		return nil, err
	}
	out := []Usage{}
	add := func(u Usage, ours bool) {
		u.Apps = append([]string{}, users[u.need]...)
		u.Removable = ours && len(u.Apps) == 0
		out = append(out, u)
	}
	for _, p := range v.places[Components] {
		if !p.online() {
			continue
		}
		entries, err := os.ReadDir(p.Path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			var receipt struct{ ID, Digest string }
			folder := filepath.Join(p.Path, e.Name())
			data, err := os.ReadFile(filepath.Join(folder, receiptName))
			if err != nil || json.Unmarshal(data, &receipt) != nil {
				continue
			}
			u := Usage{Path: folder, Kind: lock.Pack, Component: receipt.ID, need: e.Name()}
			files, err := packFiles(folder)
			for _, f := range files {
				u.Size += f.Size
			}
			// A copy that somebody made has another name.
			add(u, err == nil && len(receipt.Digest) >= 16 && e.Name() == receipt.ID+"-"+receipt.Digest[:16])
		}
	}
	for path, k := range v.verified {
		info, err := os.Stat(path)
		if err != nil || !k.matches(info) {
			continue
		}
		add(Usage{Path: path, Kind: lock.Model, Component: filepath.Base(path), Size: k.Size, need: "sha256:" + k.SHA256}, k.Installed)
	}
	slices.SortFunc(out, func(a, b Usage) int { return strings.Compare(a.Path, b.Path) })
	return out, nil
}

// users maps what is needed to the apps that need it.
func (s *Store) users(locks []string) (map[string][]string, error) {
	out := map[string][]string{}
	add := func(app, need string) {
		if !slices.Contains(out[need], app) {
			out[need] = append(out[need], app)
		}
	}
	current := func(app string, l *lock.Lock) {
		for _, c := range l.Components {
			if c.Platform == s.platform || c.Platform == lock.Any {
				add(app, need(c))
			}
		}
	}
	for _, path := range locks {
		l, err := lock.Load(path)
		if err != nil {
			return nil, fault.New("lock.invalid", map[string]any{"file": path}, "%w", err)
		}
		current(l.App, l)
	}
	files, err := filepath.Glob(filepath.Join(s.root, "apps", "*.json"))
	if err != nil {
		return nil, err
	}
	for _, file := range files {
		// A file that cannot be read may name something needed, so it stops the work.
		fields, err := readFields(file)
		if err != nil {
			return nil, err
		}
		var app, path, list string
		var versions []appVersion
		for name, into := range map[string]any{"app": &app, "path": &path, "lock": &list, "versions": &versions} {
			if raw, ok := fields[name]; ok {
				if err := json.Unmarshal(raw, into); err != nil {
					return nil, fault.New("store.damaged", map[string]any{"file": file}, "%s: %w", file, err)
				}
			}
		}
		if path != "" && gone(path) {
			continue // It was uninstalled.
		}
		for _, v := range versions {
			for _, need := range v.Needs {
				add(app, need)
			}
		}
		// An update may be in place that has not run yet. Without a list here, e.g. inside an
		// AppImage that is closed, or one of a later format, the versions above have to do.
		if l, err := lock.Load(list); err == nil {
			current(app, l)
		}
	}
	return out, nil
}

// gone tells an uninstalled program from one on a disk that is not connected: then the
// folders above it are missing too, or its mount point is missing or empty.
func gone(program string) bool {
	if _, err := os.Stat(program); !errors.Is(err, os.ErrNotExist) || awayDisk(program) {
		return false
	}
	_, err := os.Stat(filepath.Dir(filepath.Dir(program)))
	return err == nil
}

// diskBases hold the mount points of disks that come and go.
var diskBases = []string{"/mnt", "/media", "/run/media"}

func awayDisk(program string) bool {
	for _, base := range diskBases {
		rel, err := filepath.Rel(base, program)
		if err != nil || !filepath.IsLocal(rel) {
			continue
		}
		parts := strings.Split(rel, string(filepath.Separator))
		root := filepath.Join(base, parts[0])
		if u, err := user.Current(); err == nil && parts[0] == u.Username && len(parts) > 2 {
			root = filepath.Join(root, parts[1])
		}
		_, err = os.Stat(root)
		return errors.Is(err, os.ErrNotExist) || empty(root)
	}
	return false
}

// Clean removes the named things, which Usage must report as removable, and returns the
// bytes they took. What others put into the folder of a pack stays there. locks are as
// for Usage.
func (s *Store) Clean(ctx context.Context, paths []string, progress func(fetch.Progress), locks ...string) (int64, error) {
	layout, err := s.arrange(ctx, func() { fetch.NewMeter(progress, fetch.Progress{}).Stage("waiting", "") })
	if err != nil {
		return 0, err
	}
	defer layout.Release()
	var freed int64
	err = s.alone(ctx, 0, progress, func(ctx context.Context) error {
		all, err := s.usage(locks)
		if err != nil {
			return err
		}
		for _, path := range paths {
			n := slices.IndexFunc(all, func(u Usage) bool { return u.Path == filepath.Clean(path) })
			if n < 0 || !all[n].Removable {
				return fault.New("clean.needed", map[string]any{"path": path}, "%s is still needed or was not installed by SlassGear tools", path)
			}
			take := remove
			if all[n].Kind == lock.Pack {
				take = strip
			}
			if err := take(ctx, all[n].Path); err != nil {
				return err
			}
			freed += all[n].Size
			if all[n].Kind == lock.Model {
				if err := s.changeVerified(ctx, func(known map[string]verified) error { delete(known, all[n].Path); return nil }); err != nil {
					return err
				}
			}
		}
		return nil
	})
	return freed, err
}
