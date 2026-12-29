package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
	"github.com/SlassGear/kakunouko/libkakunouko/unpack"
)

type MoveOptions struct {
	// Own also moves models that the user put there. Without it they stay, and the old
	// folder is still read.
	Own      bool
	Progress func(fetch.Progress)
}

// Candidate describes a folder before the user decides to use it.
type Candidate struct {
	Path string `json:"path"`
	Free *int64 `json:"free"`
	// What a move from the current folder would take along, and, of models, what the
	// user put there and stays unless asked for.
	Installed int64 `json:"installed"`
	Own       int64 `json:"own"`
}

// CheckLocation refuses folders that cannot be used and changes nothing.
func (s *Store) CheckLocation(kind, folder string) (*Candidate, error) {
	folder, err := s.checkFolder(kind, folder)
	if err != nil {
		return nil, err
	}
	value, err := s.settings()
	if err != nil {
		return nil, err
	}
	if err := value.known(folder); err != nil {
		return nil, err
	}
	out := &Candidate{Path: folder}
	if n, err := osfs.Free(folder); err == nil {
		out.Free = &n
	}
	from := value.origin(kind, folder)
	if _, err := os.Stat(from.Path); err != nil || !from.online() || same(from.Path, folder) {
		return out, nil
	}
	size := func(own bool) (total int64, err error) {
		found, err := s.contents(value, kind, from.Path, folder, own)
		for _, u := range found.units {
			total += u.size
		}
		return total, err
	}
	if out.Installed, err = size(false); err != nil || kind != Models {
		return out, err
	}
	all, err := size(true)
	out.Own = all - out.Installed
	return out, err
}

// useWait is how long replacing a pack waits for the tools that may be using it. Moving
// and removing wait as long as the user does. Replacing must not: it holds the lock of a
// component, which one of those tools may be waiting for.
var useWait = 15 * time.Second

// arrange locks the folders to change them. Whoever does that already may be waiting for
// this tool to end. Then this one gives up: both would wait for ever.
func (s *Store) arrange(ctx context.Context, waiting func()) (*osfs.Lock, error) {
	var since time.Time
	for first := true; ; first = false {
		l, err := osfs.TryLock(s.file(filepath.Join("locks", "layout.lock")), true)
		if l != nil || err != nil {
			return l, err
		}
		if first {
			if since = time.Now(); waiting != nil {
				waiting()
			}
		}
		turn, err := osfs.TryLock(s.file(filepath.Join("locks", "alone.lock")), true)
		if err != nil {
			return nil, err
		}
		if turn != nil {
			turn.Release()
			since = time.Now()
		} else if time.Since(since) > useWait {
			return nil, fault.New("store.busy", nil, "another SlassGear tool is moving or removing files")
		}
		if err := osfs.Sleep(ctx, 200*time.Millisecond); err != nil {
			return nil, err
		}
	}
}

// alone runs action once no other open store uses the shared files. Only the wait can be
// cancelled: stopping between two files would gain nothing. A limit of 0 is none; after
// any other the error is store.inUse.
func (s *Store) alone(ctx context.Context, limit time.Duration, progress func(fetch.Progress), action func(context.Context) error) error {
	wait, stop := ctx, func() {}
	if limit > 0 {
		wait, stop = context.WithTimeout(ctx, limit)
	}
	defer stop()
	failed := func(err error) error {
		if ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
			return fault.New("store.inUse", nil, "an open SlassGear tool may be using these files")
		}
		return err
	}
	waiting := func() { fetch.NewMeter(progress, fetch.Progress{}).Stage("waiting", "") }
	// Only one at a time gives up its share: two that both did would each find the files
	// unused, while the other goes on using them.
	turn, err := s.lock(wait, "alone", true, waiting)
	if err != nil {
		return failed(err)
	}
	defer turn.Release()
	// Waiting may take as long as another tool runs, so status calls go on meanwhile.
	s.mu.Lock()
	s.use.Release()
	s.mu.Unlock()
	l, err := s.lock(wait, "use", true, waiting)
	s.mu.Lock()
	defer s.mu.Unlock()
	defer func() {
		l.Release()
		s.use, _ = s.lock(context.WithoutCancel(ctx), "use", false, nil)
	}()
	if err != nil {
		return failed(err)
	}
	return action(context.WithoutCancel(ctx))
}

// MoveLocation takes the content of one kind to another folder. The originals go last,
// when every copy is verified and on the disk and no other tool is using them. At every
// moment in between, both folders together hold everything and both are read. Asked for
// the same folder again, it goes on with a move that ended early.
func (s *Store) MoveLocation(ctx context.Context, kind, to string, o MoveOptions) error {
	to, err := s.checkFolder(kind, to)
	if err != nil {
		return err
	}
	meter := func(total int64) *fetch.Meter { return fetch.NewMeter(o.Progress, fetch.Progress{BytesTotal: total}) }
	layout, err := s.arrange(ctx, func() { meter(0).Stage("waiting", "") })
	if err != nil {
		return err
	}
	defer layout.Release()
	value, err := s.settings()
	if err != nil {
		return err
	}
	if err := value.known(to); err != nil {
		return err
	}
	from := value.origin(kind, to)
	if from.untouched {
		if _, err := os.Stat(from.Path); err != nil {
			return s.change(ctx, func(v *settings) error {
				p, err := prepare(ctx, to)
				v.places[kind] = []place{p}
				return err
			})
		}
	}
	if !from.online() {
		return offline(from.Path)
	}
	if same(from.Path, to) {
		return nil
	}
	found, err := s.contents(value, kind, from.Path, to, o.Own)
	if err != nil {
		return err
	}
	if err := found.apart(from.Path, to); err != nil {
		return err
	}
	target, err := prepare(ctx, to)
	if err != nil {
		return err
	}
	m := &move{Store: s, kind: kind, from: from, to: target, contents: found}
	if err := m.linkAhead(); err != nil {
		return err
	}
	var total int64
	for _, u := range m.units {
		total += u.size
	}
	if err := m.bring(ctx, meter(total), sameDisk(from.Path, to)); err != nil {
		return osfs.WriteError(to, err)
	}
	return s.alone(ctx, 0, o.Progress, m.finish)
}

// origin is the folder that a move to another one empties: the first, or the old one of
// a move to the same folder that ended early.
func (v *settings) origin(kind, to string) place {
	list := v.places[kind]
	if m, ok := v.moving[kind]; ok && same(m.To, to) && same(list[0].Path, to) {
		if n := slices.IndexFunc(list, func(p place) bool { return p.Path == m.From }); n > 0 {
			return list[n]
		}
	}
	return list[0]
}

// contents is what a move takes along.
type contents struct {
	units []unit
	links []link
	// Every folder in the old one, to recognise them under another name.
	folders []os.FileInfo
}

// unit is what moves in one step: a file or the folder of a pack.
type unit struct {
	name string // below the folder
	size int64
	info os.FileInfo // nil for a pack

	there    os.FileInfo // the same content in the new folder
	fresh    bool        // which this move has copied
	replaces bool        // the new folder has a pack that lacks part of this one
	waiting  bool        // for its place, under the working name
	brought  bool        // to the new folder, by this move
}

// link is one of the user's that leads to something else in the same folder.
type link struct {
	name, to string // below the folder
	text     string // as written, "" for a full path
}

const movingPrefix, oldPrefix = ".moving-", "old-"

// unfinishedWork are files that only we make, and that nobody needs after a move or a
// check that was killed: what they were made from is still there.
func unfinishedWork(name string) bool {
	return strings.HasPrefix(name, movingPrefix) || strings.HasPrefix(name, ".slassgear-probe-") || strings.HasPrefix(name, "."+markerName+"-")
}

func (s *Store) contents(v *settings, kind, folder, to string, own bool) (out contents, err error) {
	top, err := os.Stat(folder)
	if err != nil {
		return out, err
	}
	out.folders = append(out.folders, top)
	if kind == Components {
		return out, out.packs(folder)
	}
	known, err := s.verified()
	if err != nil {
		return out, err
	}
	// Other places inside this one, and our own files, are no models of the user.
	var others []os.FileInfo
	for _, list := range v.places {
		for _, p := range list {
			if info, err := os.Stat(p.Path); err == nil && !os.SameFile(info, top) {
				others = append(others, info)
			}
		}
	}
	root, err := os.Stat(s.root)
	atRoot := err == nil && os.SameFile(root, top)
	if err == nil && !atRoot {
		others = append(others, root)
	}
	held := map[string]bool{}
	base := real(folder) // The folder may be a link itself.
	err = filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if !own && errors.Is(err, fs.ErrPermission) {
				return nil // Not ours.
			}
			return err
		}
		name, err := filepath.Rel(base, path)
		if err != nil || name == "." {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if d.IsDir() {
			out.folders = append(out.folders, info)
			if atRoot && slices.Contains([]string{"locks", "apps", "releases", "adopted"}, name) || unfinishedWork(d.Name()) || packWork(d.Name()) ||
				exists(filepath.Join(path, markerName)) || exists(filepath.Join(path, receiptName)) ||
				slices.ContainsFunc(others, func(o os.FileInfo) bool { return os.SameFile(o, info) }) {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Name() == markerName || unfinishedWork(d.Name()) || atRoot && (name == "settings.json" || name == "verified.json") {
			return nil
		}
		if !d.Type().IsRegular() {
			if l, end := inner(base, folder, to, name); l != nil && own {
				out.links = append(out.links, *l)
			} else if end != "" {
				held[end] = true
			}
			return nil
		}
		k := known[filepath.Join(folder, name)]
		if own || k.Installed && k.matches(info) || kind != Models || s.unfinished(name) {
			out.units = append(out.units, unit{name: name, size: info.Size(), info: info})
		}
		return nil
	})
	out.hold(held)
	return out, err
}

func (c *contents) packs(folder string) error {
	entries, err := os.ReadDir(folder)
	if err != nil {
		return err
	}
	for _, e := range entries {
		path := filepath.Join(folder, e.Name())
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") || !exists(filepath.Join(path, receiptName)) {
			continue
		}
		u := unit{name: e.Name()}
		files, err := packFiles(path)
		if err != nil {
			return fault.New("store.damaged", map[string]any{"file": path}, "%s cannot be moved, repair it first: %w", path, err)
		}
		for _, f := range files {
			u.size += f.Size
		}
		c.units = append(c.units, u)
		if err := filepath.WalkDir(path, func(_ string, d fs.DirEntry, err error) error {
			if err != nil || !d.IsDir() {
				return err
			}
			info, err := d.Info()
			c.folders = append(c.folders, info)
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// packWork are the folders in which packs are downloaded and unpacked.
func packWork(name string) bool {
	return name == ".downloads" || strings.HasPrefix(name, ".staging-")
}

// inner looks where a link in the folder leads: to something in the same folder, which it
// describes, or, with a detour through elsewhere, only to its end there.
func inner(base, folder, to, name string) (l *link, end string) {
	text, err := os.Readlink(filepath.Join(base, name))
	if err != nil {
		return nil, ""
	}
	direct := text
	if !filepath.IsAbs(direct) {
		direct = filepath.Join(base, filepath.Dir(name), direct)
	}
	if last, err := filepath.EvalSymlinks(direct); err == nil {
		if !inside(base, last) {
			return nil, ""
		}
		end, _ = filepath.Rel(base, last)
	}
	for _, top := range []string{base, folder} {
		if !inside(top, direct) {
			continue
		}
		rel, _ := filepath.Rel(top, direct)
		if end == "" && !exists(filepath.Join(to, rel)) {
			return nil, "" // It led nowhere before, too.
		}
		if filepath.IsAbs(text) || leaves(filepath.Dir(name), text) {
			text = ""
		}
		return &link{name, rel, text}, end
	}
	return nil, end
}

// leaves reports a relative link that passes through the folders above. Those have other
// names in the new place.
func leaves(from, text string) bool {
	for _, part := range strings.FieldsFunc(text, func(r rune) bool { return r < 128 && os.IsPathSeparator(uint8(r)) }) {
		if from = filepath.Join(from, part); !filepath.IsLocal(from) {
			return true
		}
	}
	return false
}

// hold leaves files where they are that a link would no longer find.
func (c *contents) hold(ends map[string]bool) {
	c.units = slices.DeleteFunc(c.units, func(u unit) bool {
		for name := u.name; name != "."; name = filepath.Dir(name) {
			if ends[name] {
				return true
			}
		}
		return false
	})
}

// unfinished reports a download of this app that will go on in the new folder.
func (s *Store) unfinished(name string) bool {
	return slices.ContainsFunc(s.components, func(c lock.Component) bool {
		return c.Kind == lock.Model && name == fetch.PartOf(filepath.FromSlash(c.Path))
	})
}

func packFiles(folder string) ([]unpack.File, error) { return listed(filepath.Join(folder, filesName)) }

func listed(file string) ([]unpack.File, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	var list struct{ Files []unpack.File }
	err = json.Unmarshal(data, &list)
	return list.Files, err
}

// apart refuses folders that share anything. Paths alone do not tell: links, bind mounts
// and other letter case give one folder several names.
func (c *contents) apart(from, to string) error {
	a, b := real(from), real(to)
	nested := inside(a, b) || inside(b, a) || inside(from, to) || inside(to, from) || c.contain(b, "")
	if info, err := os.Stat(to); err == nil {
		nested = nested || within([]os.FileInfo{info}, a, "")
	}
	if nested {
		return fault.New("location.nested", map[string]any{"folder": to}, "%s and %s are inside each other", from, to)
	}
	names := []string{}
	for _, u := range c.units {
		names = append(names, u.name)
	}
	for _, l := range c.links {
		names = append(names, l.name)
	}
	checked := map[string]bool{b: true}
	for _, name := range names {
		target := filepath.Join(b, name)
		folder := filepath.Dir(target)
		back := false
		if !checked[folder] {
			checked[folder] = true
			there := real(folder)
			back = inside(a, there) || c.contain(there, b)
		}
		if info, err := os.Lstat(target); err == nil && !info.Mode().IsRegular() && !back {
			there := real(target)
			back = there != target && inside(a, there) || info.IsDir() && c.contain(there, b)
		}
		if back {
			return fault.New("move.linked", map[string]any{"path": filepath.Join(to, name), "folder": from}, "%s leads back into %s", filepath.Join(to, name), from)
		}
	}
	return nil
}

func (c *contents) contain(path, top string) bool { return within(c.folders, path, top) }

// within reports that path is in one of the folders, looking up as far as top.
func within(folders []os.FileInfo, path, top string) bool {
	for path != top {
		if info, err := os.Stat(path); err == nil && slices.ContainsFunc(folders, func(f os.FileInfo) bool { return os.SameFile(f, info) }) {
			return true
		}
		if filepath.Dir(path) == path {
			break
		}
		path = filepath.Dir(path)
	}
	return false
}

// real follows the links in the part of a path that exists.
func real(path string) string {
	there := osfs.Existing(path)
	out, err := filepath.EvalSymlinks(there)
	if err != nil {
		return path
	}
	rest, err := filepath.Rel(there, path)
	if err != nil {
		return path
	}
	return filepath.Join(out, rest)
}

func inside(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	return err == nil && filepath.IsLocal(rel)
}

// sameDisk tries it: devices, bind mounts and subvolumes make any other answer a guess.
var sameDisk = func(a, b string) bool {
	f, err := os.CreateTemp(a, ".slassgear-probe-")
	if err != nil {
		return false
	}
	f.Close()
	target := filepath.Join(b, filepath.Base(f.Name()))
	if os.Rename(f.Name(), target) != nil {
		os.Remove(f.Name())
		return false
	}
	os.Remove(target)
	return true
}

type move struct {
	*Store
	contents
	kind     string
	from, to place
	stayed   bool // something that was asked for
}

func (m *move) paths(name string) (source, target string) {
	return filepath.Join(m.from.Path, name), filepath.Join(m.to.Path, name)
}

func conflict(path string) error {
	return fault.New("move.conflict", map[string]any{"path": path}, "%s already holds something else", path)
}

// linkAhead makes the links in the new folder before their files come, so that one of
// both always works. Where the system does not let us, the files stay.
func (m *move) linkAhead() error {
	held := map[string]bool{}
	for _, l := range m.links {
		_, target := m.paths(l.name)
		text := l.text
		if text == "" {
			text = filepath.Join(m.to.Path, l.to)
		}
		if exists(target) {
			if now, err := os.Readlink(target); err != nil || now != text {
				return conflict(target)
			}
			continue
		}
		err := osfs.MkdirAll(filepath.Dir(target))
		if err == nil {
			err = osfs.Symlink(text, target)
		}
		if err == nil {
			err = osfs.SyncFolder(filepath.Dir(target))
		}
		if err != nil {
			held[l.to], m.stayed = true, true
		}
	}
	m.links = slices.DeleteFunc(m.links, func(l link) bool { return held[l.to] })
	m.hold(held)
	return nil
}

// bring compares with what the new folder has and, unless a rename will do, copies the rest.
func (m *move) bring(ctx context.Context, meter *fetch.Meter, near bool) error {
	var missing int64
	kept := m.units[:0]
	for _, u := range m.units {
		ok, err := m.compare(ctx, &u, meter)
		if err != nil {
			return err
		}
		if ok {
			kept = append(kept, u)
		}
		if ok && u.there == nil {
			_, target := m.paths(u.name)
			missing += max(0, u.size-sizeIn(working(target))) // An earlier try is used or removed.
		}
	}
	m.units = kept
	if near {
		return m.syncTargets()
	}
	if err := osfs.NeedSpace(m.to.Path, missing); err != nil {
		return err
	}
	for i := range m.units {
		if m.units[i].there == nil {
			if err := m.copy(ctx, &m.units[i], meter); err != nil {
				return err
			}
		}
	}
	return m.syncTargets()
}

// compare reports false for what has to stay.
func (m *move) compare(ctx context.Context, u *unit, meter *fetch.Meter) (bool, error) {
	source, target := m.paths(u.name)
	if !exists(target) {
		return true, nil
	}
	meter.Stage("verify", filepath.Base(u.name))
	info, err := os.Stat(target)
	if err != nil {
		return false, conflict(target)
	}
	if u.info == nil {
		ok, err := covers(ctx, target, source, true)
		if ok {
			u.there = info
			meter.Add(u.size)
		} else if err == nil {
			// What a move or removal left that ended early.
			if u.replaces, err = covers(ctx, source, target, true); err == nil && !u.replaces {
				err = conflict(target)
			}
		}
		return err == nil, err
	}
	if os.SameFile(info, u.info) {
		return false, nil // A hard link takes no space, and there may be no second name.
	}
	if ok, err := info.Mode().IsRegular() && info.Size() == u.size, error(nil); ok {
		if ok, err = sameContent(ctx, source, target); err != nil {
			return false, err
		}
		if ok {
			u.there = info
			meter.Add(u.size)
			return true, osfs.SyncFile(target)
		}
	}
	if strings.HasSuffix(u.name, fetch.PartOf("")) {
		return false, nil
	}
	return false, conflict(target)
}

// copy leaves the copy under its working name when it has to replace something.
func (m *move) copy(ctx context.Context, u *unit, meter *fetch.Meter) error {
	if !m.to.online() {
		return offline(m.to.Path) // Only its empty mount point may be left.
	}
	meter.Stage("copy", filepath.Base(u.name))
	source, target := m.paths(u.name)
	working := working(target)
	if err := osfs.MkdirAll(filepath.Dir(target)); err != nil {
		return err
	}
	var err error
	if u.info != nil {
		err = copyFile(ctx, source, working, u.info, meter)
	} else {
		err = copyTree(ctx, source, working, meter)
	}
	if err != nil || u.replaces {
		u.waiting = err == nil
		return err
	}
	if err := rename(ctx, working, target); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return conflict(target)
		}
		return err
	}
	u.fresh = true
	u.there, err = os.Lstat(target)
	return err
}

func sizeIn(path string) (total int64) {
	filepath.WalkDir(path, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total
}

func working(target string) string {
	return filepath.Join(filepath.Dir(target), movingPrefix+filepath.Base(target))
}

func rename(ctx context.Context, from, to string) error {
	return osfs.WhenAllowed(ctx, filepath.Dir(from), func() error { return osfs.Rename(from, to) })
}

// syncTargets puts the names of the copies on the disk.
func (m *move) syncTargets() error {
	var list []string
	for _, u := range m.units {
		if _, target := m.paths(u.name); u.brought || u.there != nil || u.waiting {
			list = append(list, filepath.Dir(target))
		}
	}
	return osfs.SyncFolders(list)
}

// finish runs while no other tool uses the files.
func (m *move) finish(ctx context.Context) error {
	if err := m.connected(); err != nil {
		return err
	}
	if err := m.change(ctx, func(v *settings) error {
		v.settle() // of a move that ended early
		v.places[m.kind] = first(m.to, v.places[m.kind], true)
		if m.kind == Models {
			delete(v.bundles, m.to.Path)
		}
		v.moving[m.kind] = moving{m.from.Path, m.to.Path}
		return nil
	}); err != nil {
		return err
	}
	if err := m.announce(ctx); err != nil {
		return err
	}
	for i := range m.units {
		if err := m.take(ctx, &m.units[i]); err != nil {
			if errors.Is(err, fs.ErrPermission) && fault.Key(err) == "" {
				return notWritable(m.from.Path, err)
			}
			return err
		}
	}
	if err := m.syncTargets(); err != nil {
		return err
	}
	for _, l := range m.links {
		source, target := m.paths(l.name)
		if _, err := os.Stat(target); err == nil {
			err = osfs.Remove(source)
			if err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		} else if err := osfs.Remove(target); err != nil { // Its file stayed.
			return err
		}
	}
	return m.forget(ctx)
}

func (m *move) connected() error {
	for _, p := range []place{m.from, m.to} {
		if !p.online() {
			return offline(p.Path)
		}
	}
	return nil
}

// announce tells what is known about the files also for their new names, before they go.
func (m *move) announce(ctx context.Context) error {
	if m.kind != Models {
		return nil
	}
	return m.changeVerified(ctx, func(known map[string]verified) error {
		for _, u := range m.units {
			source, target := m.paths(u.name)
			k, ok := known[source]
			if !ok || !k.matches(u.info) {
				continue
			}
			info := u.info // A rename keeps the time.
			if u.there != nil {
				info = u.there
			}
			if now, ok := known[target]; ok && now.matches(info) && now.SHA256 == k.SHA256 {
				continue // It may be the user's own there.
			}
			k.Modified = info.ModTime().UnixNano()
			known[target] = k
		}
		return nil
	})
}

// take renames one original, or removes it after its copy. What changed meanwhile stays.
func (m *move) take(ctx context.Context, u *unit) error {
	if err := m.connected(); err != nil {
		return err
	}
	source, target := m.paths(u.name)
	now, err := os.Lstat(source)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if u.info != nil && !unchanged(u.info, now) {
		return m.leave(ctx, u, target)
	}
	if u.there == nil && !u.waiting {
		done, err := m.rename(ctx, u, source, target)
		if done || err != nil {
			return err
		}
	}
	if u.waiting {
		if ok, err := covers(ctx, working(target), source, false); err != nil {
			return err
		} else if !ok {
			m.stayed = true
			return remove(ctx, working(target))
		}
		if err := m.swap(ctx, working(target), target); err != nil {
			return err
		}
	}
	there, err := os.Stat(target)
	if err != nil || os.SameFile(there, now) {
		m.stayed = true
		return nil
	}
	if u.info == nil {
		if ok, err := covers(ctx, target, source, false); err != nil {
			return err
		} else if !ok {
			return m.leave(ctx, u, target)
		}
		return discard(ctx, source)
	}
	if !unchanged(u.there, there) {
		m.stayed = true
		return nil
	}
	return remove(ctx, source)
}

// rename reports false when the file is on another disk after all, e.g. below a mount
// point in the old folder. Then a copy is there.
func (m *move) rename(ctx context.Context, u *unit, source, target string) (bool, error) {
	if err := osfs.MkdirAll(filepath.Dir(target)); err != nil {
		return false, err
	}
	var err error
	if u.replaces {
		err = m.swap(ctx, source, target)
	} else {
		err = rename(ctx, source, target)
	}
	if errors.Is(err, fs.ErrExist) {
		m.stayed = true
		return true, nil // It appeared just now.
	}
	if !osfs.CrossDevice(err) {
		u.brought = err == nil
		return u.brought, err
	}
	if err := osfs.NeedSpace(target, u.size); err != nil {
		return false, err
	}
	if err := m.copy(ctx, u, fetch.NewMeter(nil, fetch.Progress{})); err != nil {
		return false, osfs.WriteError(m.to.Path, err)
	}
	if err := m.syncTargets(); err != nil {
		return false, err
	}
	return false, m.announce(ctx)
}

// swap puts a pack in the place of one that lacks part of it.
func (m *move) swap(ctx context.Context, from, target string) error {
	aside := filepath.Join(filepath.Dir(target), movingPrefix+oldPrefix+filepath.Base(target))
	if err := remove(ctx, aside); err != nil {
		return err
	}
	if err := rename(ctx, target, aside); err != nil {
		return err
	}
	if err := rename(ctx, from, target); err != nil {
		return errors.Join(err, os.Rename(aside, target))
	}
	if err := osfs.SyncFolder(filepath.Dir(target)); err != nil {
		return err
	}
	return remove(ctx, aside)
}

// leave drops a copy that is out of date already.
func (m *move) leave(ctx context.Context, u *unit, target string) error {
	m.stayed = true
	if !u.fresh {
		return nil
	}
	if u.info == nil {
		return discard(ctx, target)
	}
	if now, err := os.Lstat(target); err != nil || !unchanged(u.there, now) {
		return nil
	}
	return remove(ctx, target)
}

// discard removes a pack. Half of one must not look like a whole.
func discard(ctx context.Context, folder string) error {
	aside := working(folder)
	if err := remove(ctx, aside); err != nil {
		return err
	}
	if err := rename(ctx, folder, aside); err != nil {
		return err
	}
	if err := osfs.SyncFolder(filepath.Dir(folder)); err != nil {
		return err
	}
	return remove(ctx, aside)
}

// remains looks at what is in the old folder: its folders, unfinished work that nobody
// needs, and whether anything else is left.
func (m *move) remains(top string) (folders, rest []string, left bool) {
	filepath.WalkDir(top, func(path string, d fs.DirEntry, err error) error {
		switch {
		case err != nil:
			left = true
			return nil
		case path != top && (m.spare(top, path) || m.kind == Components && packWork(d.Name()) && filepath.Dir(path) == top):
			rest = append(rest, path)
			if d.IsDir() {
				return filepath.SkipDir
			}
		case d.IsDir():
			folders = append(folders, path)
		case path != filepath.Join(top, markerName):
			left = true
		}
		return nil
	})
	return folders, rest, left
}

// spare reports unfinished work. What has a working name is only that while the real
// thing is there: a rename may have come back after a power cut.
func (m *move) spare(top, path string) bool {
	name, isWork := strings.CutPrefix(filepath.Base(path), movingPrefix)
	if !isWork {
		return unfinishedWork(filepath.Base(path))
	}
	rel, err := filepath.Rel(top, filepath.Dir(path))
	if err != nil {
		return false
	}
	names := []string{name}
	if old, ok := strings.CutPrefix(name, oldPrefix); ok && m.kind == Components {
		names = append(names, old)
	}
	return slices.ContainsFunc(names, func(name string) bool {
		source, target := m.paths(filepath.Join(rel, name))
		return exists(source) || exists(target)
	})
}

// forget stops reading the old folder once nothing is left in it.
func (m *move) forget(ctx context.Context) error {
	top := real(m.from.Path)
	_, rest, _ := m.remains(top)
	if !m.from.online() {
		return offline(m.from.Path) // It looks empty because its disk is gone.
	}
	for _, path := range rest {
		if err := remove(ctx, path); err != nil {
			return err
		}
	}
	taken := map[string]string{} // from where to where
	for _, u := range m.units {
		if source, target := m.paths(u.name); !exists(source) {
			taken[source] = target
		}
	}
	if err := m.connected(); err != nil {
		return err
	}
	if m.kind == Models {
		if err := m.changeVerified(ctx, func(known map[string]verified) error {
			for source := range taken {
				delete(known, source)
			}
			return nil
		}); err != nil {
			return err
		}
	}
	var folders []string
	left, used := false, false
	if err := m.change(ctx, func(v *settings) error {
		folders, _, left = m.remains(top) // Again, for what came meanwhile.
		if !m.from.online() {
			return offline(m.from.Path)
		}
		v.settle()
		for sha, path := range v.files {
			if now, ok := taken[path]; ok {
				v.files[sha] = now
			}
		}
		if !m.stayed {
			delete(v.moving, m.kind)
		}
		if !left {
			v.places[m.kind] = slices.DeleteFunc(v.places[m.kind], func(p place) bool { return p.Path == m.from.Path })
		}
		for _, list := range v.places {
			used = used || slices.ContainsFunc(list, func(p place) bool { return same(p.Path, m.from.Path) })
		}
		return nil
	}); err != nil || used || left {
		return err
	}
	osfs.Remove(filepath.Join(top, markerName))
	if info, err := os.Lstat(m.from.Path); err == nil && !info.IsDir() {
		folders = folders[1:] // The user's link would lead nowhere.
	}
	for _, f := range slices.Backward(folders) {
		osfs.Remove(f) // Only empty ones go.
	}
	return nil
}

func unchanged(before, now os.FileInfo) bool {
	return now.Mode().IsRegular() && before.Size() == now.Size() && before.ModTime().Equal(now.ModTime())
}

// alike compares size and time of an original and its copy. FAT keeps only every second one.
func alike(a, b os.FileInfo) bool {
	coarse := (a.ModTime().Nanosecond() == 0 || b.ModTime().Nanosecond() == 0) && a.ModTime().Sub(b.ModTime()).Abs() <= 2*time.Second
	return a.Size() == b.Size() && (coarse || a.ModTime().Equal(b.ModTime()))
}

// covers reports that everything in the folder part is in the folder whole as well. With
// hash, size and time are not enough.
func covers(ctx context.Context, whole, part string, hash bool) (bool, error) {
	differs := errors.New("differs")
	err := filepath.WalkDir(part, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(part, path)
		if err != nil {
			return err
		}
		other := filepath.Join(whole, rel)
		info, err := os.Lstat(other)
		if err != nil || info.Mode().Type() != d.Type() {
			return differs
		}
		switch {
		case d.IsDir():
			return nil
		case d.Type()&fs.ModeSymlink != 0:
			a, errA := os.Readlink(path)
			b, errB := os.Readlink(other)
			if errA != nil || errB != nil || a != b {
				return differs
			}
			return nil
		case !d.Type().IsRegular():
			return differs
		}
		mine, err := d.Info()
		if err != nil {
			return err
		}
		if os.SameFile(mine, info) || mine.Size() != info.Size() {
			return differs
		}
		if !hash && alike(mine, info) {
			return nil
		}
		ok, err := sameContent(ctx, path, other)
		if err == nil && !ok {
			err = differs
		}
		return err
	})
	if err == differs {
		return false, nil
	}
	return err == nil, err
}

func sameContent(ctx context.Context, a, b string) (bool, error) {
	x, err := hashFile(ctx, a)
	if err != nil {
		return false, err
	}
	y, err := hashFile(ctx, b)
	return x == y, err
}

func hashFile(ctx context.Context, path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	_, err = io.CopyBuffer(h, osfs.Reader(ctx, f), make([]byte, 4<<20))
	return hex.EncodeToString(h.Sum(nil)), err
}

func copyFile(ctx context.Context, from, to string, info os.FileInfo, m *fetch.Meter) error {
	stamp := func() error {
		return osfs.WhenAllowed(ctx, filepath.Dir(to), func() error { return osfs.Chtimes(to, info.ModTime()) })
	}
	if done, err := os.Lstat(to); err == nil {
		// Left by a move that ended early. Its size and time do not say what is in it.
		ok := done.Mode().IsRegular() && done.Size() == info.Size()
		if ok {
			if ok, err = sameContent(ctx, from, to); err != nil {
				return err
			}
		}
		if ok {
			m.Add(info.Size())
			return errors.Join(stamp(), osfs.SyncFile(to))
		}
		if err := remove(ctx, to); err != nil {
			return err
		}
	}
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	var out *os.File
	err = osfs.WhenAllowed(ctx, filepath.Dir(to), func() (err error) {
		if err := osfs.Before("create", to); err != nil {
			return err
		}
		out, err = os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm()|0o600)
		return err
	})
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.CopyBuffer(io.MultiWriter(out, h, m), osfs.Reader(ctx, in), make([]byte, 4<<20))
	if err = errors.Join(err, out.Close()); err != nil {
		return err
	}
	if err := errors.Join(stamp(), osfs.SyncFile(to)); err != nil {
		return err
	}
	if got, err := hashFile(ctx, to); err != nil {
		return err
	} else if got != hex.EncodeToString(h.Sum(nil)) {
		return fault.New("move.damaged", map[string]any{"path": to}, "%s differs from its original", to)
	}
	return nil
}

func copyTree(ctx context.Context, from, to string, m *fetch.Meter) error {
	// What an earlier try left and the original does not have.
	err := filepath.WalkDir(to, func(path string, d fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(to, path)
		if err != nil {
			return err
		}
		if info, err := os.Lstat(filepath.Join(from, rel)); err == nil && info.Mode().Type() == d.Type() {
			return nil
		}
		if err := remove(ctx, path); err != nil || !d.IsDir() {
			return err
		}
		return filepath.SkipDir
	})
	if err != nil {
		return err
	}
	var folders []string
	err = filepath.WalkDir(from, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(from, path)
		if err != nil {
			return err
		}
		target := filepath.Join(to, rel)
		switch {
		case d.IsDir():
			folders = append(folders, target)
			if exists(target) {
				return nil
			}
			if err := osfs.Before("mkdir", target); err != nil {
				return err
			}
			return os.Mkdir(target, 0o755)
		case d.Type()&fs.ModeSymlink != 0:
			text, err := os.Readlink(path)
			if err != nil {
				return err
			}
			if err := osfs.Remove(target); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			return osfs.Symlink(text, target)
		case d.Type().IsRegular():
			info, err := d.Info()
			if err != nil {
				return err
			}
			return copyFile(ctx, path, target, info, m)
		}
		return fmt.Errorf("%s is not a regular file", path)
	})
	if err != nil {
		return err
	}
	return osfs.SyncFolders(folders)
}
