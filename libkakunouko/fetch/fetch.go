// Package fetch downloads pinned files from the first source that delivers them.
package fetch

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// A source that was delivering gets this many more tries after a dropped connection
// before the next one takes over.
const sourceRetries = 2

type Fetcher struct {
	Client *http.Client
	// A source below SlowRate bytes per second for SlowWindow gives way to the next.
	SlowRate   int64
	SlowWindow time.Duration
	// Idle ends a connection that sends nothing for this long.
	Idle time.Duration
	// Clear makes way for a file that is there in full, or is nil.
	Clear func() error

	// unnamed: the content is not known, so nothing is continued. Then the partial file has
	// a name that only we use, and can go at any time.
	unnamed bool
}

func New(userAgent string) *Fetcher {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.DialContext = (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	t.ResponseHeaderTimeout = 30 * time.Second
	// The bytes are pinned as they are stored, not as a server might compress them.
	t.DisableCompression = true
	return &Fetcher{Client: &http.Client{Transport: agent{t, userAgent}},
		SlowRate: 512 << 10, SlowWindow: 20 * time.Second, Idle: 60 * time.Second}
}

type agent struct {
	next http.RoundTripper
	name string
}

func (a agent) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("User-Agent", a.name)
	return a.next.RoundTrip(r)
}

type tooSlow struct{ rate float64 }

func (e tooSlow) Error() string { return fmt.Sprintf("only %.0f KB/s", e.rate/1024) }

var (
	errWrongContent = errors.New("the file is not the pinned version")
	errCannotResume = errors.New("the source cannot resume")
)

// local marks failures of this computer: no other source would help.
type local struct{ error }

func (e local) Unwrap() error { return e.error }

type failure struct {
	url  string
	err  error
	rate float64
}

// PartOf is where an unfinished download of path is kept.
func PartOf(path string) string { return path + ".part" }

func (d *Fetcher) partOf(path string) string {
	if d.unnamed {
		return PartOf(path + ".slassgear")
	}
	return PartOf(path)
}

// part is a partial file. Every version continues the same one, so its name is a common
// one, and what an earlier run left cannot be told from that of another program. So it is
// continued, but only what this call wrote is deleted.
type part struct {
	path  string
	size  int64 // that it had before
	aside string
	wrong bool
}

// drop makes way for a start from nothing.
func (p *part) drop(wrong bool) error {
	if p.size == 0 || p.aside != "" {
		if err := os.Remove(p.path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	aside := osfs.FreeName(p.path+"-kept", "")
	if err := os.Rename(p.path, aside); err != nil {
		return err
	}
	p.aside, p.wrong = aside, wrong
	return os.Truncate(aside, p.size) // Without what we added.
}

// settle removes what drop kept if all of it is in the whole file after all. Without one,
// it is the partial file again if it has more.
func (p *part) settle(whole string) {
	if p.aside == "" {
		return
	}
	in := func(whole, part string) bool {
		ok, err := StartsWith(context.Background(), whole, part, nil)
		return ok && err == nil
	}
	if whole != "" {
		if in(whole, p.aside) {
			os.Remove(p.aside)
		}
	} else if sizeOf(p.path) == 0 || !p.wrong && in(p.aside, p.path) {
		os.Remove(p.path)
		os.Rename(p.aside, p.path)
	}
}

// File downloads f to path, which must not exist. A later call, even by another
// process, continues the partial file. Sources share it, because they serve the same
// pinned bytes. The caller holds the lock for path.
func (d *Fetcher) File(ctx context.Context, urls []string, path string, f lock.File, m *Meter) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	p := &part{path: d.partOf(path)}
	if info, err := os.Lstat(p.path); err == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("%s is not a regular file", p.path)
		}
		p.size = info.Size()
	}
	err := d.file(ctx, urls, path, p, f, m, len(urls) > 1)
	if err != nil {
		path = ""
	}
	p.settle(path)
	return err
}

func (d *Fetcher) file(ctx context.Context, urls []string, path string, p *part, f lock.File, m *Meter, leaveSlow bool) error {
	start := m.Done()
	var failures, slow []failure
	for _, u := range urls {
		for try := 0; ; try++ {
			before := sizeOf(p.path)
			if before > f.Size {
				if err := p.drop(true); err != nil {
					return err
				}
				before = 0
			}
			m.rewind(start, before)
			err := d.once(ctx, u, path, f, m, leaveSlow)
			if err == nil {
				return nil
			}
			var here local
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if errors.As(err, &here) {
				return osfs.WriteError(filepath.Dir(path), here.error)
			}
			var lazy tooSlow
			if errors.As(err, &lazy) {
				slow = append(slow, failure{u, err, lazy.rate})
				break
			}
			again := sizeOf(p.path) > before
			if errors.Is(err, errWrongContent) {
				// Resuming could never succeed. The wrong bytes may be older than this
				// source, so it gets a clean try.
				if err := p.drop(true); err != nil {
					return err
				}
				again = before > 0
			}
			if !again || try == sourceRetries {
				failures = append(failures, failure{u, err, 0})
				break
			}
		}
	}
	if len(slow) > 0 {
		// Nobody was fast enough, so the fastest finishes the file.
		sort.SliceStable(slow, func(i, j int) bool { return slow[i].rate > slow[j].rate })
		urls = nil
		for _, s := range slow {
			urls = append(urls, s.url)
		}
		m.rewind(start, 0)
		return d.file(ctx, urls, path, p, f, m, false)
	}
	var fresh []string
	for _, x := range failures {
		if errors.Is(x.err, errCannotResume) {
			fresh = append(fresh, x.url)
		}
	}
	if len(fresh) > 0 {
		// Nobody could continue what is here, so it starts again.
		m.rewind(start, 0)
		return d.fromStart(ctx, fresh, path, p, f, m)
	}
	return allFailed(f, failures)
}

func (d *Fetcher) fromStart(ctx context.Context, urls []string, path string, p *part, f lock.File, m *Meter) error {
	var failures []failure
	start := m.Done()
	for _, u := range urls {
		if err := p.drop(false); err != nil {
			return err
		}
		m.rewind(start, 0)
		err := d.once(ctx, u, path, f, m, false)
		var here local
		if err == nil || ctx.Err() != nil {
			return err
		}
		if errors.As(err, &here) {
			return osfs.WriteError(filepath.Dir(path), here.error)
		}
		failures = append(failures, failure{u, err, 0})
	}
	return allFailed(f, failures)
}

func allFailed(f lock.File, failures []failure) error {
	var details []string
	for _, x := range failures {
		details = append(details, host(x.url)+": "+reason(x.err))
	}
	return fault.New("network.allFailed", map[string]any{"file": f.Name, "sources": details}, "%s: %s", f.Name, strings.Join(details, "; "))
}

func (d *Fetcher) once(ctx context.Context, u, path string, f lock.File, m *Meter, leaveSlow bool) error {
	part := d.partOf(path)
	offset := sizeOf(part)
	m.stage("download", f.Name, host(u))
	m.Add(offset)
	if offset < f.Size {
		if err := d.receive(ctx, u, part, offset, f, m, leaveSlow); err != nil {
			return err
		}
	}
	m.stage("verify", f.Name, "")
	switch err := Verify(ctx, part, f, nil); {
	case errors.Is(err, errWrongContent):
		return err
	case err != nil:
		return local{err}
	}
	if d.Clear != nil {
		if err := d.Clear(); err != nil {
			return local{err}
		}
	}
	if _, err := os.Lstat(path); err == nil {
		return local{fmt.Errorf("%s appeared during the download", path)}
	}
	return wrapLocal(osfs.WhenAllowed(ctx, filepath.Dir(path), func() error { return os.Rename(part, path) }))
}

func (d *Fetcher) receive(ctx context.Context, u, part string, offset int64, f lock.File, m *Meter, leaveSlow bool) (err error) {
	if err := osfs.NeedSpace(filepath.Dir(part), f.Size-offset); err != nil {
		return local{err}
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	res, err := d.Client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	want := http.StatusOK
	if offset > 0 {
		want = http.StatusPartialContent
	}
	switch {
	case res.StatusCode == http.StatusOK && offset > 0:
		// It cannot resume, but another source might. What is here is kept for that.
		return errCannotResume
	case res.StatusCode != want:
		return errors.New("HTTP " + res.Status)
	case offset > 0 && res.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", offset, f.Size-1, f.Size):
		return errors.New("the source sent another range")
	case strings.Contains(res.Header.Get("Content-Type"), "text/html"):
		// A sign-in or error page must not end up inside the partial file.
		return errors.New("the source sent a web page")
	case offset == 0 && res.ContentLength >= 0 && res.ContentLength != f.Size:
		return fmt.Errorf("the source has another version, %d bytes instead of %d", res.ContentLength, f.Size)
	}
	out, err := os.OpenFile(part, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return local{err}
	}
	defer func() {
		if e := errors.Join(out.Sync(), out.Close()); e != nil && err == nil {
			err = local{e}
		}
	}()
	idle := time.AfterFunc(d.Idle, cancel)
	defer idle.Stop()
	// Small enough that a trickling connection still notices its own speed.
	buf := make([]byte, 64<<10)
	mark, received := time.Now(), int64(0)
	for offset < f.Size {
		n, err := res.Body.Read(buf)
		idle.Reset(d.Idle)
		if offset+int64(n) > f.Size {
			return errors.New("the source sent too much")
		}
		if n > 0 {
			if _, err := out.Write(buf[:n]); err != nil {
				return local{err}
			}
			offset += int64(n)
			received += int64(n)
			m.Add(int64(n))
		}
		if err != nil && offset < f.Size {
			return fmt.Errorf("connection closed after %d of %d bytes: %w", offset, f.Size, err)
		}
		if past := time.Since(mark); leaveSlow && offset < f.Size && past >= d.SlowWindow {
			if rate := float64(received) / past.Seconds(); rate < float64(d.SlowRate) {
				return tooSlow{rate}
			}
			mark, received = time.Now(), 0
		}
	}
	return nil
}

// StartsWith compares up to the end of part, or to the first difference. m may be nil.
func StartsWith(ctx context.Context, whole, part string, m *Meter) (bool, error) {
	a, err := os.Open(whole)
	if err != nil {
		return false, err
	}
	defer a.Close()
	b, err := os.Open(part)
	if err != nil {
		return false, err
	}
	defer b.Close()
	x, y := make([]byte, 1<<20), make([]byte, 1<<20)
	for {
		if err := ctx.Err(); err != nil {
			return false, err
		}
		n, end := io.ReadFull(b, y)
		if end != nil && end != io.EOF && end != io.ErrUnexpectedEOF {
			return false, end
		}
		if _, err := io.ReadFull(a, x[:n]); err == io.EOF || err == io.ErrUnexpectedEOF {
			return false, nil
		} else if err != nil {
			return false, err
		}
		if !bytes.Equal(x[:n], y[:n]) {
			return false, nil
		}
		m.Add(int64(n))
		if end != nil {
			return true, nil
		}
	}
}

// Verify hashes path and compares it with f. m may be nil. Only the size counts when no
// hash is known, which never happens with files of a lock.
func Verify(ctx context.Context, path string, f lock.File, m *Meter) error {
	in, err := os.Open(path)
	if err != nil {
		return err
	}
	defer in.Close()
	if info, err := in.Stat(); err != nil {
		return err
	} else if info.Size() != f.Size {
		return errWrongContent
	}
	h := sha256.New()
	if _, err := io.CopyBuffer(io.MultiWriter(h, m), osfs.Reader(ctx, in), make([]byte, 4<<20)); err != nil {
		return err
	}
	if f.SHA256 != "" && hex.EncodeToString(h.Sum(nil)) != f.SHA256 {
		return errWrongContent
	}
	return nil
}

// WrongContent reports a file that was read in full and is not the pinned one.
func WrongContent(err error) bool { return errors.Is(err, errWrongContent) }

func wrapLocal(err error) error {
	if err == nil {
		return nil
	}
	return local{err}
}

func sizeOf(path string) int64 {
	info, err := os.Stat(path)
	if err != nil {
		return 0
	}
	return info.Size()
}

func host(u string) string {
	p, err := url.Parse(u)
	if err != nil {
		return ""
	}
	return p.Host
}

// reason drops the address that net/http repeats in front of every failure.
func reason(err error) string {
	var e *url.Error
	if errors.As(err, &e) {
		return e.Err.Error()
	}
	return err.Error()
}
