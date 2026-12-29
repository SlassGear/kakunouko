package osfs

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func tryLock(f *os.File, exclusive bool) (bool, error) {
	flags := uint32(windows.LOCKFILE_FAIL_IMMEDIATELY)
	if exclusive {
		flags |= windows.LOCKFILE_EXCLUSIVE_LOCK
	}
	err := windows.LockFileEx(windows.Handle(f.Fd()), flags, 0, 1, 0, new(windows.Overlapped))
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) || errors.Is(err, windows.ERROR_IO_PENDING) {
		return false, nil
	}
	return err == nil, err
}

func free(path string) (int64, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	var n uint64
	if err := windows.GetDiskFreeSpaceEx(p, &n, nil, nil); err != nil {
		return 0, err
	}
	return int64(n), nil
}

func maxFile(path string) int64 {
	full, err := filepath.Abs(path)
	if err != nil {
		return 0
	}
	p, err := windows.UTF16PtrFromString(full)
	if err != nil {
		return 0
	}
	root := make([]uint16, windows.MAX_LONG_PATH)
	name := make([]uint16, windows.MAX_PATH)
	if windows.GetVolumePathName(p, &root[0], uint32(len(root))) != nil ||
		windows.GetVolumeInformation(&root[0], nil, 0, nil, nil, nil, &name[0], uint32(len(name))) != nil {
		return 0
	}
	if strings.HasPrefix(windows.UTF16ToString(name), "FAT") {
		return 1<<32 - 1
	}
	return 0
}

func diskFull(err error) bool {
	return errors.Is(err, windows.ERROR_DISK_FULL) || errors.Is(err, windows.ERROR_HANDLE_DISK_FULL)
}

func Denied(err error) bool {
	return errors.Is(err, fs.ErrPermission) || errors.Is(err, windows.ERROR_SHARING_VIOLATION)
}

func CrossDevice(err error) bool { return errors.Is(err, windows.ERROR_NOT_SAME_DEVICE) }

func renameNew(from, to string) error { return renameUnlessThere(from, to) }

const SyncsFolders = false

// Windows has no such call for folders; NTFS keeps names in its journal.
func syncFolder(string) error { return nil }
