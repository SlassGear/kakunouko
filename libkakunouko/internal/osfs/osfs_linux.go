package osfs

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

func tryLock(f *os.File, exclusive bool) (bool, error) {
	how := unix.LOCK_SH
	if exclusive {
		how = unix.LOCK_EX
	}
	for {
		err := unix.Flock(int(f.Fd()), how|unix.LOCK_NB)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if errors.Is(err, unix.EWOULDBLOCK) {
			return false, nil
		}
		return err == nil, err
	}
}

func free(path string) (int64, error) {
	var s unix.Statfs_t
	if err := unix.Statfs(path, &s); err != nil {
		return 0, err
	}
	return int64(s.Bavail) * int64(s.Bsize), nil
}

func maxFile(path string) int64 {
	var s unix.Statfs_t
	if unix.Statfs(path, &s) == nil && s.Type == unix.MSDOS_SUPER_MAGIC {
		return 1<<32 - 1
	}
	return 0
}

func diskFull(err error) bool { return errors.Is(err, unix.ENOSPC) || errors.Is(err, unix.EDQUOT) }

// Denied is about security software, which Linux desktops do not have: a refusal lasts.
func Denied(error) bool { return false }

// CrossDevice reports a rename that needs a copy instead.
func CrossDevice(err error) bool { return errors.Is(err, unix.EXDEV) }
