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

// unit is what moves in one step: a model file or the folder of a pack.
type unit struct {
	name string // below the folder
	size int64
	info os.FileInfo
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
	out := &Candidate{Path: folder}
	if n, err := osfs.Free(folder); err == nil {
		out.Free = &n
	}
	from := value.places[kind][0]
	if _, err := os.Stat(from.Path); err != nil || !from.online() || same(from.Path, folder) {
		return out, nil
	}
	size := func(own bool) (total int64, err error) {
		units, err := s.units(kind, from.Path, own)
		for _, u := range units {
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

// MoveLocation takes the content of one kind to another folder. The originals go last,
// when every copy is verified and no other tool is using them. At every moment in
// between, both folders together hold everything and both are read.
func (s *Store) MoveLocation(ctx context.Context, kind, to string, o MoveOptions) error {
	to, err := s.checkFolder(kind, to)
	if err != nil {
		return err
	}
	meter := func(total int64) *fetch.Meter { return fetch.NewMeter(o.Progress, fetch.Progress{BytesTotal: total}) }
	waiting := func() { meter(0).Stage("waiting", "") }
	layout, err := s.lock(ctx, "layout", true, waiting)
	if err != nil {
		return err
	}
	defer layout.Release()
	value, err := s.settings()
	if err != nil {
		return err
	}
	from := value.places[kind][0]
	if from.untouched {
		if _, err := os.Stat(from.Path); err != nil {
			p, err := prepare(ctx, to)
			if err != nil {
				return err
			}
			return s.change(ctx, func(v *settings) error { v.places[kind] = []place{p}; return nil })
		}
	}
	if !from.online() {
		return offline(from.Path)
	}
	if same(from.Path, to) {
		return nil
	}
	if inside(from.Path, to) || inside(to, from.Path) {
		return fault.New("location.nested", map[string]any{"folder": to}, "%s and %s are inside each other", from.Path, to)
	}
	target, err := prepare(ctx, to)
	if err != nil {
		return err
	}
	units, err := s.units(kind, from.Path, o.Own)
	if err != nil {
		return err
	}
	near := sameDisk(from.Path, to)
	if !near {
		if err := s.copyAll(ctx, units, from.Path, to, meter); err != nil {
			return osfs.WriteError(to, err)
		}
	}

	return s.alone(ctx, 0, o.Progress, func(ctx context.Context) error {
		if err := s.change(ctx, func(v *settings) error {
			v.places[kind] = first(target, v.places[kind], true)
			return nil
		}); err != nil {
			return err
		}
		for _, u := range units {
			if err := s.take(ctx, kind, u, from.Path, to, near); err != nil {
				return err
			}
		}
		return s.forget(ctx, kind, from.Path)
	})
}

// useWait is how long replacing a pack waits for the tools that may be using it. Moving
// and removing wait as long as the user does. Replacing must not: it holds the lock of a
// component, which one of those tools may be waiting for.
var useWait = 15 * time.Second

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

func inside(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	return err == nil && filepath.IsLocal(rel)
}

func (s *Store) units(kind, folder string, own bool) ([]unit, error) {
	var out []unit
	if kind == Components {
		entries, err := os.ReadDir(folder)
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			path := filepath.Join(folder, e.Name())
			if _, err := os.Stat(filepath.Join(path, receiptName)); err != nil || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			u := unit{name: e.Name()}
			files, err := packFiles(path)
			if err != nil {
				return nil, fault.New("store.damaged", map[string]any{"file": path}, "%s cannot be moved, repair it first: %w", path, err)
			}
			for _, f := range files {
				u.size += f.Size
			}
			out = append(out, u)
		}
		return out, nil
	}
	known, err := s.verified()
	if err != nil {
		return nil, err
	}
	err = filepath.WalkDir(folder, func(path string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() || d.Name() == markerName {
			return err
		}
		name, err := filepath.Rel(folder, path)
		if err != nil {
			return err
		}
		if kind == Models && !own && !known[path].Installed && !s.unfinished(name) {
			return nil
		}
		info, err := d.Info()
		out = append(out, unit{name, info.Size(), info})
		return err
	})
	return out, err
}

// unfinished reports a download of this app that will go on in the new folder.
func (s *Store) unfinished(name string) bool {
	return slices.ContainsFunc(s.components, func(c lock.Component) bool {
		return c.Kind == lock.Model && name == fetch.PartOf(filepath.FromSlash(c.Path))
	})
}

func packFiles(folder string) ([]unpack.File, error) {
	data, err := os.ReadFile(filepath.Join(folder, filesName))
	if err != nil {
		return nil, err
	}
	var list struct{ Files []unpack.File }
	err = json.Unmarshal(data, &list)
	return list.Files, err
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

func (s *Store) copyAll(ctx context.Context, units []unit, from, to string, meter func(int64) *fetch.Meter) error {
	var total, missing int64
	for _, u := range units {
		total += u.size
		if _, err := os.Lstat(filepath.Join(to, u.name)); err != nil {
			missing += u.size
		}
	}
	if err := osfs.NeedSpace(to, missing); err != nil {
		return err
	}
	m := meter(total)
	for _, u := range units {
		m.Stage("copy", filepath.Base(u.name))
		source, target := filepath.Join(from, u.name), filepath.Join(to, u.name)
		if _, err := os.Lstat(target); err == nil {
			if ok, err := s.equal(ctx, source, target, u); err != nil {
				return err
			} else if !ok {
				return fault.New("move.conflict", map[string]any{"path": target}, "%s already holds something else", target)
			}
			m.Add(u.size)
			continue
		}
		working := filepath.Join(filepath.Dir(target), ".moving-"+filepath.Base(target))
		var err error
		if u.info != nil {
			err = copyFile(ctx, source, working, u.info, m)
		} else {
			err = copyTree(ctx, source, working, m)
		}
		if err != nil {
			return err
		}
		if err := osfs.WhenAllowed(ctx, to, func() error { return os.Rename(working, target) }); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) equal(ctx context.Context, a, b string, u unit) (bool, error) {
	if u.info == nil {
		x, errX := os.ReadFile(filepath.Join(a, receiptName))
		y, errY := os.ReadFile(filepath.Join(b, receiptName))
		return errX == nil && errY == nil && string(x) == string(y), nil
	}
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
	if done, err := os.Lstat(to); err == nil && done.Mode().IsRegular() && done.Size() == info.Size() && done.ModTime().Equal(info.ModTime()) {
		m.Add(info.Size()) // The time is set last, so this copy was finished.
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	var out *os.File
	err = osfs.WhenAllowed(ctx, filepath.Dir(to), func() (err error) {
		out, err = os.OpenFile(to, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode().Perm()|0o600)
		return err
	})
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.CopyBuffer(io.MultiWriter(out, h, m), osfs.Reader(ctx, in), make([]byte, 4<<20))
	if err = errors.Join(err, out.Sync(), out.Close()); err != nil {
		return err
	}
	if got, err := hashFile(ctx, to); err != nil {
		return err
	} else if got != hex.EncodeToString(h.Sum(nil)) {
		return fault.New("move.damaged", map[string]any{"path": to}, "%s differs from its original", to)
	}
	return osfs.WhenAllowed(ctx, filepath.Dir(to), func() error { return os.Chtimes(to, info.ModTime(), info.ModTime()) })
}

func copyTree(ctx context.Context, from, to string, m *fetch.Meter) error {
	return filepath.WalkDir(from, func(path string, d fs.DirEntry, err error) error {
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
			return os.MkdirAll(target, 0o755)
		case d.Type()&fs.ModeSymlink != 0:
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			if err := os.Remove(target); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			return os.Symlink(link, target)
		case d.Type().IsRegular():
			info, err := d.Info()
			if err != nil {
				return err
			}
			return copyFile(ctx, path, target, info, m)
		}
		return fmt.Errorf("%s is not a regular file", path)
	})
}

// take removes one original after its copy, or renames it on the same disk.
func (s *Store) take(ctx context.Context, kind string, u unit, from, to string, near bool) error {
	source, target := filepath.Join(from, u.name), filepath.Join(to, u.name)
	if u.info != nil {
		now, err := os.Stat(source)
		if err != nil || now.Size() != u.info.Size() || !now.ModTime().Equal(u.info.ModTime()) {
			return nil // Changed since it was copied: it stays, and its folder is still read.
		}
	}
	if near {
		if _, err := os.Lstat(target); err == nil {
			ok, err := s.equal(ctx, source, target, u)
			if err != nil {
				return err
			}
			if !ok {
				return fault.New("move.conflict", map[string]any{"path": target}, "%s already holds something else", target)
			}
			near = false
		} else {
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			if err := osfs.WhenAllowed(ctx, from, func() error { return os.Rename(source, target) }); err != nil {
				return err
			}
		}
	}
	if kind == Models {
		if err := s.changeVerified(ctx, func(known map[string]verified) error {
			k, ok := known[source]
			delete(known, source)
			if info, err := os.Stat(target); ok && err == nil && k.Size == info.Size() {
				k.Modified = info.ModTime().UnixNano()
				known[target] = k
			}
			return nil
		}); err != nil {
			return err
		}
	}
	if near {
		return nil
	}
	return remove(ctx, source)
}

// forget stops reading a folder once nothing is left in it.
func (s *Store) forget(ctx context.Context, kind, folder string) error {
	if kind == Components {
		if err := remove(ctx, filepath.Join(folder, ".downloads")); err != nil {
			return err
		}
	}
	var folders []string
	left := false
	err := filepath.WalkDir(folder, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			folders = append(folders, path)
		} else if d.Name() != markerName {
			left = true
		}
		return nil
	})
	if err != nil || left {
		return err
	}
	if err := s.change(ctx, func(v *settings) error {
		v.places[kind] = slices.DeleteFunc(v.places[kind], func(p place) bool { return p.Path == folder })
		return nil
	}); err != nil {
		return err
	}
	os.Remove(filepath.Join(folder, markerName))
	for _, f := range slices.Backward(folders) {
		os.Remove(f) // Only empty ones go.
	}
	return nil
}
