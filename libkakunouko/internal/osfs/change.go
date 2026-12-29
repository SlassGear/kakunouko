package osfs

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Before is called ahead of every change below, so that a test can end or fail the work
// at each of them. Its error is the result of the change.
var Before = func(change string, paths ...string) error { return nil }

// Rename moves a file or folder to a name that is free. It never replaces anything.
func Rename(from, to string) error {
	if err := Before("rename", from, to); err != nil {
		return &os.LinkError{Op: "rename", Old: from, New: to, Err: err}
	}
	return renameNew(from, to)
}

func renameUnlessThere(from, to string) error {
	if _, err := os.Lstat(to); err == nil {
		return &os.LinkError{Op: "rename", Old: from, New: to, Err: fs.ErrExist}
	}
	return os.Rename(from, to)
}

func Remove(path string) error {
	if err := Before("remove", path); err != nil {
		return err
	}
	return os.Remove(path)
}

func RemoveAll(path string) error {
	if err := Before("remove all", path); err != nil {
		return err
	}
	return os.RemoveAll(path)
}

func Symlink(to, path string) error {
	if err := Before("link", path); err != nil {
		return err
	}
	return os.Symlink(to, path)
}

// MkdirAll creates path and what is missing above it, for good.
func MkdirAll(path string) error {
	there := Existing(path)
	if there == path {
		return os.MkdirAll(path, 0o755) // Fails when it is a file.
	}
	if err := Before("mkdir", path); err != nil {
		return err
	}
	if err := os.MkdirAll(path, 0o755); err != nil {
		return err
	}
	for path != there {
		path = filepath.Dir(path)
		if err := SyncFolder(path); err != nil {
			return err
		}
	}
	return nil
}

// SyncFolder waits until the names in a folder are on the disk. Syncing a file does not
// do that. File systems and systems without it are left to their own order.
func SyncFolder(path string) error {
	if err := Before("sync folder", path); err != nil {
		return err
	}
	return syncFolder(path)
}

// SyncFolders does each folder once.
func SyncFolders(list []string) error {
	list = slices.Clone(list)
	slices.Sort(list)
	for _, path := range slices.Compact(list) {
		if err := SyncFolder(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

// SyncFile waits until the content of a file is on the disk.
func SyncFile(path string) error {
	if err := Before("sync", path); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_RDWR, 0) // Windows wants to be allowed to write.
	if err != nil {
		if f, err = os.Open(path); err != nil {
			return err
		}
	}
	err = f.Sync()
	if errors.Is(err, fs.ErrPermission) {
		err = nil
	}
	return errors.Join(err, f.Close())
}

func Chtimes(path string, modified time.Time) error {
	if err := Before("time", path); err != nil {
		return err
	}
	return os.Chtimes(path, modified, modified)
}
