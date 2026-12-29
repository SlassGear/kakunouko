package store

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// source serves data the way Hugging Face does: the hash is on a redirect to the storage.
func source(t *testing.T, data []byte, sha string) string {
	var s *httptest.Server
	s = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/x" {
			if sha != "" {
				w.Header().Set("X-Linked-Etag", `"`+sha+`"`)
			}
			http.Redirect(w, r, s.URL+"/storage", http.StatusFound)
			return
		}
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
	}))
	t.Cleanup(s.Close)
	return s.URL + "/x"
}

func TestFetchModel(t *testing.T) {
	good, other := random(5, 300<<10), random(6, 300<<10)
	sha := pin("", good).SHA256
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<html>sign in"))
	}))
	defer page.Close()
	for name, c := range map[string]struct {
		urls     []string
		sha      string
		verified bool
		want     string
	}{
		"published hash":               {urls: []string{page.URL, source(t, good, sha)}, verified: true},
		"other content is left out":    {urls: []string{source(t, good, sha), source(t, other, pin("", other).SHA256)}, verified: true},
		"the app knows the hash":       {urls: []string{source(t, other, ""), source(t, good, "")}, sha: strings.ToUpper(sha), verified: true},
		"no hash anywhere":             {urls: []string{source(t, good, "")}},
		"wrong for the published hash": {urls: []string{source(t, other, sha)}, want: "network.allFailed"},
		"not what the app knows":       {urls: []string{source(t, other, "")}, sha: sha, want: "network.allFailed"},
		"only a page":                  {urls: []string{page.URL}, want: "network.allFailed"},
		"unencrypted":                  {urls: []string{"http://example.invalid/x"}, want: "mirror.invalid"},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			s := w.open("one")
			got, err := s.FetchModel(ctx, UserFile{URLs: c.urls, SHA256: c.sha, Path: "loras/a.safetensors"})
			path := filepath.Join(w.home, "models", "loras", "a.safetensors")
			if c.want != "" {
				key(t, err, c.want)
				if _, err := os.Stat(path); err == nil {
					t.Error("it was installed anyway")
				}
				return
			}
			check(t, err)
			if data, _ := os.ReadFile(path); !bytes.Equal(data, good) || got.Path != path || got.SHA256 != sha || got.Verified != c.verified {
				t.Errorf("got %+v", got)
			}
			// It is the user's: cleaning must not offer it.
			usage, err := s.Usage()
			check(t, err)
			if len(usage) != 1 || usage[0].Removable {
				t.Errorf("usage = %+v", usage)
			}
			again, err := s.FetchModel(ctx, UserFile{URLs: []string{"https://example.invalid/"}, Path: "loras/a.safetensors"})
			check(t, err)
			if again.SHA256 != sha {
				t.Errorf("again = %+v", again)
			}
			_, err = s.FetchModel(ctx, UserFile{URLs: c.urls, SHA256: pin("", other).SHA256, Path: "loras/a.safetensors"})
			key(t, err, "file.wrong")
		})
	}
	s := newWorld(t).open("one")
	for _, bad := range []string{"../a", "/a", "a\\b", "con", ""} {
		if _, err := s.FetchModel(ctx, UserFile{URLs: []string{page.URL}, Path: bad}); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestTokensStayWithTheirHost(t *testing.T) {
	var seen [2]string
	data := random(7, 1000)
	storage := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen[1] += r.Header.Get("Authorization")
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
	}))
	defer storage.Close()
	site := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen[0] = r.Header.Get("Authorization")
		http.Redirect(w, r, storage.URL, http.StatusFound)
	}))
	defer site.Close()
	w := newWorld(t)
	w.fetcher.Client = site.Client() // Both servers use the same test certificate.
	_, err := w.open("one").FetchModel(ctx, UserFile{URLs: []string{site.URL}, Path: "a.bin", Tokens: map[string]string{strings.TrimPrefix(site.URL, "https://"): "secret"}})
	check(t, err)
	if seen != [2]string{"Bearer secret", ""} {
		t.Errorf("sent %q", seen)
	}
}
