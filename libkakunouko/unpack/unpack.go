// Package unpack extracts pinned archives. They were hashed before, so the checks
// here are for mistakes in a pack, not against an attacker.
package unpack

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/ulikunitz/xz"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
)

const (
	maxBytes = 64 << 30
	maxFiles = 500_000
)

// File is one unpacked file, by its path with forward slashes.
type File struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
	// Modified is the time it has on the disk, 0 in lists of older versions.
	Modified int64 `json:"modified_ns,omitempty"`
}

type job struct {
	ctx         context.Context
	target      string
	files       []File
	bytes       int64
	entries     int
	links       [][2]string // symbolic: written last, so that nothing is written through one
	directories map[string]bool
	buf         []byte
}

// Extract joins parts and unpacks them into target, an empty folder. The meter counts
// the archive's bytes.
func Extract(ctx context.Context, format string, parts []string, target string, m *fetch.Meter) ([]File, error) {
	j := &job{ctx: ctx, target: target, directories: map[string]bool{}, buf: make([]byte, 1<<20)}
	in, err := join(parts)
	if err != nil {
		return nil, err
	}
	defer in.Close()
	if format == "zip" {
		err = j.zip(in, m)
	} else {
		err = j.tar(format, io.TeeReader(osfs.Reader(ctx, io.NewSectionReader(in, 0, in.size)), m))
	}
	if err == nil {
		err = j.link()
	}
	if err != nil {
		return nil, osfs.WriteError(target, err)
	}
	return j.files, nil
}

func (j *job) tar(format string, in io.Reader) error {
	in = bufio.NewReaderSize(in, 1<<20)
	var err error
	switch format {
	case "tar.gz":
		in, err = gzip.NewReader(in)
	case "tar.xz":
		in, err = xz.NewReader(in)
	default:
		return fmt.Errorf("unknown archive format %s", format)
	}
	if err != nil {
		return err
	}
	t := tar.NewReader(in)
	for {
		h, err := t.Next()
		if errors.Is(err, io.EOF) {
			// Reads what tar did not need, so that the compression's checksum is compared too.
			_, err = io.Copy(io.Discard, in)
			return err
		}
		if err != nil {
			return err
		}
		switch h.Typeflag {
		case tar.TypeDir:
			err = j.directory(h.Name)
		case tar.TypeReg:
			err = j.file(h.Name, h.Size, h.FileInfo().Mode(), h.ModTime, t)
		case tar.TypeSymlink:
			err = j.symlink(h.Name, h.Linkname)
		case tar.TypeLink:
			err = j.hardlink(h.Name, h.Linkname)
		case tar.TypeXGlobalHeader:
		default:
			err = fmt.Errorf("%s: unsupported entry type %q", h.Name, h.Typeflag)
		}
		if err != nil {
			return err
		}
	}
}

func (j *job) zip(in *joined, m *fetch.Meter) error {
	z, err := zip.NewReader(in, in.size)
	if err != nil {
		return err
	}
	for _, f := range z.File {
		if err := j.zipEntry(f); err != nil {
			return err
		}
		m.Add(int64(f.CompressedSize64))
	}
	return nil
}

func (j *job) zipEntry(f *zip.File) error {
	mode := f.Mode()
	if mode.IsDir() {
		return j.directory(f.Name)
	}
	in, err := f.Open()
	if err != nil {
		return err
	}
	defer in.Close()
	if mode&os.ModeSymlink != 0 {
		to, err := io.ReadAll(io.LimitReader(in, 4096))
		if err != nil {
			return err
		}
		return j.symlink(f.Name, string(to))
	}
	if !mode.IsRegular() {
		return fmt.Errorf("%s: unsupported entry type", f.Name)
	}
	return j.file(f.Name, int64(f.UncompressedSize64), mode, f.Modified, in)
}

func (j *job) place(name string) (rel, full string, err error) {
	rel = path.Clean(strings.TrimSuffix(name, "/"))
	if !filepath.IsLocal(filepath.FromSlash(rel)) || strings.ContainsAny(name, `\:`) {
		return "", "", fmt.Errorf("unsafe path in the archive: %q", name)
	}
	if j.entries++; j.entries > maxFiles {
		return "", "", errors.New("the archive has too many files")
	}
	return rel, filepath.Join(j.target, filepath.FromSlash(rel)), nil
}

func (j *job) mkdir(full string) error {
	if j.directories[full] {
		return nil
	}
	j.directories[full] = true
	return osfs.WhenAllowed(j.ctx, j.target, func() error { return os.MkdirAll(full, 0o755) })
}

func (j *job) directory(name string) error {
	_, full, err := j.place(name)
	if err != nil {
		return err
	}
	return j.mkdir(full)
}

func (j *job) file(name string, size int64, mode os.FileMode, modified time.Time, in io.Reader) error {
	rel, full, err := j.place(name)
	if err != nil {
		return err
	}
	if j.bytes += size; size < 0 || j.bytes > maxBytes {
		return errors.New("the archive is too large")
	}
	if err := j.mkdir(filepath.Dir(full)); err != nil {
		return err
	}
	perm := os.FileMode(0o644)
	if mode&0o111 != 0 {
		perm = 0o755
	}
	var out *os.File
	// Only opening is tried again: the archive is a stream and cannot go back.
	err = osfs.WhenAllowed(j.ctx, j.target, func() (err error) {
		out, err = os.OpenFile(full, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
		return err
	})
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.CopyBuffer(io.MultiWriter(out, h), osfs.Reader(j.ctx, io.LimitReader(in, size+1)), j.buf)
	if err = errors.Join(err, out.Close()); err != nil {
		return err
	}
	if n != size {
		return fmt.Errorf("%s: %d bytes instead of %d", name, n, size)
	}
	if !modified.IsZero() {
		// Python compares the time of a source file with its compiled copy.
		err := osfs.WhenAllowed(j.ctx, j.target, func() error { return os.Chtimes(full, modified, modified) })
		if err != nil {
			return err
		}
	}
	info, err := os.Stat(full) // Some file systems keep only every second one.
	if err != nil {
		return err
	}
	j.files = append(j.files, File{rel, size, hex.EncodeToString(h.Sum(nil)), info.ModTime().UnixNano()})
	return nil
}

func (j *job) symlink(name, to string) error {
	rel, full, err := j.place(name)
	if err != nil {
		return err
	}
	if path.IsAbs(to) || strings.ContainsAny(to, `\:`) || !filepath.IsLocal(filepath.FromSlash(path.Join(path.Dir(rel), to))) {
		return fmt.Errorf("%s: link leaves the pack: %q", name, to)
	}
	j.links = append(j.links, [2]string{full, to})
	return nil
}

func (j *job) hardlink(name, to string) error {
	rel, full, err := j.place(name)
	if err != nil {
		return err
	}
	from, source, err := j.place(to)
	if err != nil {
		return err
	}
	if err := j.mkdir(filepath.Dir(full)); err != nil {
		return err
	}
	if err := osfs.WhenAllowed(j.ctx, j.target, func() error { return os.Link(source, full) }); err != nil {
		return err
	}
	for _, f := range j.files {
		if f.Path == from {
			f.Path = rel
			j.files = append(j.files, f)
			break
		}
	}
	return nil
}

func (j *job) link() error {
	for _, l := range j.links {
		if err := j.mkdir(filepath.Dir(l[0])); err != nil {
			return err
		}
		if err := os.Symlink(filepath.FromSlash(l[1]), l[0]); err != nil {
			return fault.New("pack.link", map[string]any{"file": filepath.Base(l[0])}, "%w", err)
		}
	}
	return nil
}

// joined reads several files as one.
type joined struct {
	files []*os.File
	sizes []int64
	size  int64
}

func join(paths []string) (*joined, error) {
	j := &joined{}
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			j.Close()
			return nil, err
		}
		j.files = append(j.files, f)
		info, err := f.Stat()
		if err != nil {
			j.Close()
			return nil, err
		}
		j.sizes = append(j.sizes, info.Size())
		j.size += info.Size()
	}
	return j, nil
}

func (j *joined) ReadAt(p []byte, off int64) (n int, err error) {
	for i, size := range j.sizes {
		if off >= size {
			off -= size
			continue
		}
		want := p[n:min(int64(len(p)), int64(n)+size-off)]
		got, err := j.files[i].ReadAt(want, off)
		n += got
		if got < len(want) {
			return n, err
		}
		if n == len(p) {
			return n, nil
		}
		off = 0
	}
	return n, io.EOF
}

func (j *joined) Close() {
	for _, f := range j.files {
		f.Close()
	}
}
