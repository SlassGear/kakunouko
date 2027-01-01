package fetch

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

var content = func() []byte {
	b := make([]byte, 1<<20)
	rand.New(rand.NewSource(1)).Read(b)
	return b
}()

var pinned = func() lock.File {
	sum := sha256.Sum256(content)
	return lock.File{Name: "a.bin", Size: int64(len(content)), SHA256: hex.EncodeToString(sum[:])}
}()

func serve(t *testing.T, h http.HandlerFunc) string {
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	return s.URL + "/a.bin"
}

func good(w http.ResponseWriter, r *http.Request) {
	http.ServeContent(w, r, "a.bin", time.Time{}, bytes.NewReader(content))
}

// drops sends n bytes per request and then closes the connection.
func drops(n int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var from int
		fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-", &from)
		w.Header().Set("Content-Length", fmt.Sprint(len(content)-from))
		if from > 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", from, len(content)-1, len(content)))
			w.WriteHeader(http.StatusPartialContent)
		}
		w.Write(content[from:min(from+n, len(content))])
		if from+n < len(content) {
			w.(http.Flusher).Flush()
			panic(http.ErrAbortHandler)
		}
	}
}

func get(t *testing.T, d *Fetcher, path string, urls ...string) error {
	t.Helper()
	err := d.File(context.Background(), urls, path, pinned, nil)
	if err == nil {
		if got, _ := os.ReadFile(path); !bytes.Equal(got, content) {
			t.Error("wrong content was installed")
		}
		if _, err := os.Stat(PartOf(path)); err == nil {
			t.Error("the partial file is still there")
		}
	} else if _, e := os.Stat(path); e == nil {
		t.Error("a failed download was installed")
	}
	return err
}

func TestResumesAfterDrops(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub", "a.bin")
	if err := get(t, New("test"), path, serve(t, drops(400<<10))); err != nil {
		t.Fatal(err)
	}
}

func TestNextSourceContinuesTheSameFile(t *testing.T) {
	var from atomic.Value
	next := serve(t, func(w http.ResponseWriter, r *http.Request) {
		from.Store(r.Header.Get("Range"))
		good(w, r)
	})
	path := filepath.Join(t.TempDir(), "a.bin")
	// It delivers a little per try and gets three of them.
	if err := get(t, New("test"), path, serve(t, drops(100<<10)), next); err != nil {
		t.Fatal(err)
	}
	if got := from.Load(); got != fmt.Sprintf("bytes=%d-", 300<<10) {
		t.Errorf("the second source was asked for %q", got)
	}
}

func TestBadSourcesGiveWay(t *testing.T) {
	bad := map[string]http.HandlerFunc{
		"status": func(w http.ResponseWriter, r *http.Request) { http.Error(w, "no", http.StatusForbidden) },
		"webpage": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			w.Write(content)
		},
		"other version": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Write(content[:1000])
		},
		"wrong bytes": func(w http.ResponseWriter, r *http.Request) {
			http.ServeContent(w, r, "a.bin", time.Time{}, bytes.NewReader(make([]byte, len(content))))
		},
	}
	for name, h := range bad {
		t.Run(name, func(t *testing.T) {
			if err := get(t, New("test"), filepath.Join(t.TempDir(), "a.bin"), serve(t, h), serve(t, good)); err != nil {
				t.Error(err)
			}
			err := get(t, New("test"), filepath.Join(t.TempDir(), "a.bin"), serve(t, h))
			if fault.Key(err) != "network.allFailed" {
				t.Errorf("alone: %v", err)
			}
		})
	}
}

func TestPartialFileFromBefore(t *testing.T) {
	noRange := serve(t, func(w http.ResponseWriter, r *http.Request) { r.Header.Del("Range"); good(w, r) })
	for name, c := range map[string]struct {
		part []byte
		urls []string
		kept bool // It may be from another program.
	}{
		"good":                       {content[:1000], []string{serve(t, good)}, false},
		"complete":                   {content, []string{"http://127.0.0.1:1/unreachable"}, false},
		"wrong bytes":                {make([]byte, 1000), []string{serve(t, good)}, true},
		"too long":                   {make([]byte, len(content)+1), []string{serve(t, good)}, true},
		"first source cannot resume": {content[:1000], []string{noRange, serve(t, good)}, false},
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "a.bin")
			if err := os.WriteFile(PartOf(path), c.part, 0o644); err != nil {
				t.Fatal(err)
			}
			if err := get(t, New("test"), path, c.urls...); err != nil {
				t.Error(err)
			}
			if got, err := os.ReadFile(PartOf(path) + "-kept"); c.kept != (err == nil) || c.kept && !bytes.Equal(got, c.part) {
				t.Errorf("kept %d bytes, %v", len(got), err)
			}
		})
	}
	// With no other source, starting again is the only way.
	path := filepath.Join(t.TempDir(), "a.bin")
	os.WriteFile(PartOf(path), content[:1000], 0o644)
	if err := get(t, New("test"), path, noRange); err != nil {
		t.Errorf("only source cannot resume: %v", err)
	}
	if left, _ := filepath.Glob(path + ".*"); len(left) > 0 {
		t.Errorf("left: %v", left)
	}
	// Nor does it cost what was there when that fails as well.
	path = filepath.Join(t.TempDir(), "a.bin")
	os.WriteFile(PartOf(path), content[:200<<10], 0o644)
	if err := get(t, New("test"), path, serve(t, func(w http.ResponseWriter, r *http.Request) { r.Header.Del("Range"); drops(100<<10)(w, r) })); err == nil {
		t.Error("it was downloaded")
	}
	if got, _ := os.ReadFile(PartOf(path)); !bytes.Equal(got, content[:200<<10]) {
		t.Errorf("%d bytes are left", len(got))
	}
	if left, _ := filepath.Glob(path + ".*"); len(left) != 1 {
		t.Errorf("left: %v", left)
	}
}

func trickle(delay time.Duration) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var from int
		fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-", &from)
		http.ServeContent(slowly{w, delay, r.Context()}, r, "a.bin", time.Time{}, bytes.NewReader(content))
	}
}

type slowly struct {
	http.ResponseWriter
	delay time.Duration
	ctx   context.Context
}

func (s slowly) Write(p []byte) (n int, err error) {
	for n < len(p) && err == nil && s.ctx.Err() == nil {
		var k int
		k, err = s.ResponseWriter.Write(p[n:min(n+16<<10, len(p))])
		s.ResponseWriter.(http.Flusher).Flush()
		n += k
		time.Sleep(s.delay)
	}
	return n, err
}

func TestSlowSourceGivesWay(t *testing.T) {
	d := New("test")
	d.SlowRate, d.SlowWindow = 10<<20, 50*time.Millisecond
	var asked atomic.Int32
	fast := serve(t, func(w http.ResponseWriter, r *http.Request) { asked.Add(1); good(w, r) })
	if err := get(t, d, filepath.Join(t.TempDir(), "a.bin"), serve(t, trickle(20*time.Millisecond)), fast); err != nil {
		t.Error(err)
	}
	if asked.Load() == 0 {
		t.Error("the slow source was kept")
	}
	// When all are slow, the file is still finished.
	if err := get(t, d, filepath.Join(t.TempDir(), "a.bin"), serve(t, trickle(8*time.Millisecond)), serve(t, trickle(4*time.Millisecond))); err != nil {
		t.Error(err)
	}
}

func TestSilentSourceIsDropped(t *testing.T) {
	d := New("test")
	d.Idle = 100 * time.Millisecond
	silent := serve(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", fmt.Sprint(len(content)))
		w.Write(content[:1000])
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	if err := get(t, d, filepath.Join(t.TempDir(), "a.bin"), silent, serve(t, good)); err != nil {
		t.Error(err)
	}
}

func TestCancelKeepsThePartialFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.bin")
	ctx, cancel := context.WithCancel(context.Background())
	m := NewMeter(func(p Progress) {
		if p.BytesDone > 0 {
			cancel()
		}
	}, Progress{BytesTotal: pinned.Size})
	m.last = time.Time{}
	err := New("test").File(ctx, []string{serve(t, trickle(5*time.Millisecond))}, path, pinned, m)
	if err != context.Canceled {
		t.Fatalf("got %v", err)
	}
	if sizeOf(PartOf(path)) == 0 {
		t.Error("nothing was kept")
	}
	if err := get(t, New("test"), path, serve(t, good)); err != nil {
		t.Error(err)
	}
}

func TestLocalFailureStopsAtOnce(t *testing.T) {
	var asked atomic.Int32
	u := serve(t, func(w http.ResponseWriter, r *http.Request) { asked.Add(1); good(w, r) })
	dir := t.TempDir()
	path := filepath.Join(dir, "a.bin")
	if err := os.Mkdir(PartOf(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := New("test").File(context.Background(), []string{u, u}, path, pinned, nil); err == nil || asked.Load() != 0 {
		t.Errorf("got %v after %d requests", err, asked.Load())
	}
}

func TestErrorNamesEverySource(t *testing.T) {
	err := get(t, New("test"), filepath.Join(t.TempDir(), "a.bin"), "http://127.0.0.1:1/x",
		serve(t, func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }))
	if err == nil || strings.Count(err.Error(), "127.0.0.1") < 2 || !strings.Contains(err.Error(), "404") {
		t.Errorf("got %v", err)
	}
}
