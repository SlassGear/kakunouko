package store

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
	"github.com/SlassGear/kakunouko/libkakunouko/unpack"
)

// Programs and people put songs, models and extensions into the folder of a pack. So we
// take away only what we can show to be ours, one file at a time, and never the folder.

// hashable is the size up to which a file is hashed when its time leaves a doubt. A
// larger one counts as somebody else's.
const hashable = 64 << 20

// sieve tells our files in the folder of a pack from those of others.
type sieve struct {
	folder  string
	pack    string // the one that replaces it, "" for none
	files   map[string]unpack.File
	folders map[string]bool // that hold our files
	since   time.Time       // when it was installed; what was written later may be changed
	// take is called for what is not ours, a file or a whole folder, and reports false for
	// a folder that has to be looked into.
	take func(name string) (bool, error)
	drop bool // removes what is ours
}

func sift(ctx context.Context, v sieve, files []unpack.File) error {
	v.files, v.folders = map[string]unpack.File{}, map[string]bool{}
	for _, f := range files {
		v.files[f.Path] = f
		for at := path.Dir(f.Path); at != "." && !v.folders[at]; at = path.Dir(at) {
			v.folders[at] = true
		}
	}
	// Written last. A move keeps the times.
	for _, name := range []string{filesName, receiptName} {
		if info, err := os.Lstat(filepath.Join(v.folder, name)); err == nil {
			v.since = info.ModTime()
		}
	}
	if err := v.sort(ctx, ""); err != nil || !v.drop {
		return err
	}
	// Until here it is known what the folder was, should this end early.
	for _, name := range []string{receiptName, filesName} {
		if err := v.remove(ctx, name); err != nil {
			return err
		}
	}
	os.Remove(v.folder) // Only if it is empty.
	return nil
}

func (v *sieve) sort(ctx context.Context, folder string) error {
	entries, err := os.ReadDir(filepath.Join(v.folder, folder))
	if err != nil {
		return err
	}
	for _, e := range entries {
		name := path.Join(folder, e.Name())
		if name == receiptName || name == filesName {
			continue
		}
		if e.IsDir() {
			cache := e.Name() == "__pycache__" && (folder == "" || v.folders[folder])
			if !v.folders[name] && !cache && !hollow(filepath.Join(v.folder, name)) {
				if done, err := v.take(name); err != nil || done {
					if err != nil {
						return err
					}
					continue
				}
			}
			if err := v.sort(ctx, name); err != nil {
				return err
			}
			if v.drop {
				os.Remove(filepath.Join(v.folder, name)) // Only if it is empty.
			}
			continue
		}
		if !v.ours(ctx, name, e) {
			_, err = v.take(name)
		} else if v.drop {
			err = v.remove(ctx, name)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (v *sieve) remove(ctx context.Context, name string) error {
	file := filepath.Join(v.folder, name)
	err := osfs.WhenAllowed(ctx, filepath.Dir(file), func() error { return osfs.Remove(file) })
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

func (v *sieve) ours(ctx context.Context, name string, e fs.DirEntry) bool {
	file := filepath.Join(v.folder, name)
	if !e.Type().IsRegular() {
		// The list has no links. Those of a pack never leave it.
		to, err := os.Readlink(file)
		return err == nil && !filepath.IsAbs(to) && filepath.IsLocal(filepath.Join(path.Dir(name), to)) &&
			(v.pack == "" || exists(filepath.Join(v.pack, name)))
	}
	f, listed := v.files[name]
	if !listed {
		return v.compiled(name)
	}
	info, err := e.Info()
	if err != nil || info.Size() != f.Size {
		return false
	}
	if !info.ModTime().After(v.since) {
		return true
	}
	return f.Size <= hashable && fetch.Verify(ctx, file, lock.File{Size: f.Size, SHA256: f.SHA256}, nil) == nil
}

// compiled reports what Python made of a module of ours: __pycache__/x.cpython-312.opt-1.pyc.
func (v *sieve) compiled(name string) bool {
	folder, file := path.Split(name)
	file, ok := strings.CutSuffix(file, ".pyc")
	if !ok || path.Base(folder) != "__pycache__" {
		return false
	}
	if strings.HasPrefix(path.Ext(file), ".opt-") {
		file = strings.TrimSuffix(file, path.Ext(file))
	}
	_, ours := v.files[path.Join(folder, "..", strings.TrimSuffix(file, path.Ext(file))+".py")]
	return ours
}

// hollow reports a folder with nothing but folders in it.
func hollow(folder string) bool {
	return filepath.WalkDir(folder, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			err = fs.ErrExist
		}
		return err
	}) == nil
}

// strip removes our files from the folder of a pack, and the folder if nothing else is in it.
func strip(ctx context.Context, folder string) error {
	files, err := packFiles(folder)
	if err != nil {
		return err
	}
	return sift(ctx, sieve{folder: folder, drop: true, take: func(string) (bool, error) { return true, nil }}, files)
}

// giveBack puts what others had in replaced copies of a pack, which are in working, into
// the new one. What has no place there goes to a folder beside it. files are those of the
// pack. With drop our old files go as well.
func giveBack(ctx context.Context, working, pack string, files []unpack.File, drop bool) error {
	entries, err := os.ReadDir(working)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	kept := ""
	for _, e := range entries {
		if e.Name() == "pack" || !e.IsDir() {
			continue
		}
		v := sieve{folder: filepath.Join(working, e.Name()), pack: pack, drop: drop}
		v.take = func(name string) (bool, error) {
			from := filepath.Join(v.folder, name)
			if to := filepath.Join(pack, name); exists(to) {
				if isFolder(from) && isFolder(to) {
					return false, nil
				}
			} else if exists(pack) && isFolder(osfs.Existing(filepath.Dir(to))) {
				return true, carry(ctx, from, to)
			}
			if kept == "" || exists(filepath.Join(kept, name)) {
				kept = osfs.FreeName(pack+"-kept", "")
			}
			return true, carry(ctx, from, filepath.Join(kept, name))
		}
		if err := sift(ctx, v, files); err != nil {
			return err
		}
	}
	if drop {
		os.Remove(working) // Only if it is empty.
	}
	return nil
}

func carry(ctx context.Context, from, to string) error {
	if err := osfs.MkdirAll(filepath.Dir(to)); err != nil {
		return err
	}
	return rename(ctx, from, to)
}

// isFolder reports a real one, no link to one.
func isFolder(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.IsDir()
}
