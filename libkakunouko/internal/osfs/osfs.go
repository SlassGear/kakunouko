// Package osfs holds what differs between file systems and systems: locks between
// processes, free space, and files that security software holds for a moment.
package osfs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
)

// Lock is held until Release or the end of the process, however it ends.
type Lock struct{ file *os.File }

func (l *Lock) Release() {
	if l != nil && l.file != nil {
		l.file.Close()
		l.file = nil
	}
}

// TryLock returns nil without an error when another holder is in the way.
func TryLock(path string, exclusive bool) (*Lock, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	// The file is never removed: another process could hold a lock on the old one.
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	ok, err := tryLock(f, exclusive)
	if err != nil || !ok {
		f.Close()
		return nil, err
	}
	return &Lock{f}, nil
}

// WaitLock polls, so that it can be cancelled. waiting is called once if it has to wait.
func WaitLock(ctx context.Context, path string, exclusive bool, waiting func()) (*Lock, error) {
	for first := true; ; first = false {
		l, err := TryLock(path, exclusive)
		if l != nil || err != nil {
			return l, err
		}
		if first && waiting != nil {
			waiting()
		}
		if err := Sleep(ctx, 200*time.Millisecond); err != nil {
			return nil, err
		}
	}
}

func Sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// Waits between tries when the system refuses a file; a virus scan usually lets go
// within a few of them.
var deniedWaits = []time.Duration{500 * time.Millisecond, time.Second, 2 * time.Second, 3 * time.Second, 4 * time.Second}

// WhenAllowed runs action again while the system refuses a file. Security software
// does this to freshly unpacked programs, for a moment or for good. A lasting refusal
// names the folder to trust.
func WhenAllowed(ctx context.Context, folder string, action func() error) error {
	for i := 0; ; i++ {
		err := action()
		if err == nil || !Denied(err) {
			return err
		}
		if i == len(deniedWaits) {
			name := ""
			var p *fs.PathError
			var l *os.LinkError
			if errors.As(err, &p) {
				name = filepath.Base(p.Path)
			} else if errors.As(err, &l) {
				name = filepath.Base(l.Old)
			}
			return fault.New("file.denied", map[string]any{"file": name, "folder": folder}, "%w", err)
		}
		if err := Sleep(ctx, deniedWaits[i]); err != nil {
			return err
		}
	}
}

// ReadFile tries again for a moment: Windows refuses a file that is just being replaced.
func ReadFile(path string) ([]byte, error) {
	for i := 0; ; i++ {
		data, err := os.ReadFile(path)
		if err == nil || !Denied(err) || i == 10 {
			return data, err
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// Existing returns the nearest parent of path that exists.
func Existing(path string) string {
	for {
		if _, err := os.Stat(path); err == nil || filepath.Dir(path) == path {
			return path
		}
		path = filepath.Dir(path)
	}
}

// FreeName returns base+ext, with a number in between when that is taken.
func FreeName(base, ext string) string {
	for n := 1; ; n++ {
		path := base + ext
		if n > 1 {
			path = fmt.Sprintf("%s-%d%s", base, n, ext)
		}
		if _, err := os.Lstat(path); err != nil {
			return path
		}
	}
}

// Free returns the bytes this user can still write at path, which need not exist yet.
func Free(path string) (int64, error) { return free(Existing(path)) }

// NeedSpace fails when path has less than size bytes left, plus a little for the system.
func NeedSpace(path string, size int64) error {
	have, err := Free(path)
	if err != nil || size <= 0 {
		return nil // Some network folders do not tell; writing will.
	}
	if need := size + 64<<20; have < need {
		return noSpace(path, need, have, nil)
	}
	return nil
}

func noSpace(path string, need, have int64, cause error) error {
	e := fault.New("disk.full", map[string]any{"folder": path, "need": need, "free": have}, "not enough free space in %s", path)
	if cause != nil {
		return errors.Join(e, cause)
	}
	return e
}

// WriteError turns a full disk into the failure the user can act on.
func WriteError(path string, err error) error {
	if err != nil && diskFull(err) {
		have, _ := Free(path)
		return noSpace(path, 0, have, err)
	}
	return err
}

// MaxFile returns the largest file the file system at path can hold, 0 for no limit
// that matters here.
func MaxFile(path string) int64 { return maxFile(Existing(path)) }

// WriteJSON replaces path in one step: a reader sees the old file or the new one.
func WriteJSON(ctx context.Context, path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if err := Before("write", path); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(path)+"-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(data, '\n'))
	err = errors.Join(err, f.Sync(), f.Close())
	if err != nil {
		return WriteError(dir, err)
	}
	if err := Before("replace", path); err != nil {
		return err
	}
	if err := WhenAllowed(ctx, dir, func() error { return os.Rename(f.Name(), path) }); err != nil {
		return err
	}
	return SyncFolder(dir)
}

// Reader stops with the context, for copies that take minutes.
func Reader(ctx context.Context, r io.Reader) io.Reader { return ctxReader{ctx, r} }

type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}
