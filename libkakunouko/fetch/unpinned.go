package fetch

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// Unpinned downloads a file that no lock names, e.g. one from a link of the user.
// Hugging Face and ModelScope publish the SHA-256 of their files. When a source does,
// the file is pinned to it, and sources with other content are left out. Otherwise the
// returned File has no SHA256, and nobody but the server vouches for the content.
// tokens are sent as bearer tokens to exactly the named hosts.
func (d *Fetcher) Unpinned(ctx context.Context, urls []string, path string, want lock.File, tokens map[string]string, m func(int64) *Meter) (lock.File, error) {
	d = d.with(tokens)
	name := filepath.Base(path)
	var failures []failure
	var offers []offer
	for _, u := range urls {
		o, err := d.ask(ctx, u)
		if ctx.Err() != nil {
			return want, ctx.Err()
		}
		if err != nil {
			failures = append(failures, failure{u, err, 0})
			continue
		}
		offers = append(offers, o)
	}
	pin := lock.File{Name: name, SHA256: want.SHA256, Size: want.Size}
	for _, o := range offers {
		if pin.SHA256 == "" && o.sha != "" {
			pin.SHA256, pin.Size = o.sha, o.size
		}
	}
	if pin.SHA256 != "" {
		var same []string
		for _, o := range offers {
			if o.sha != "" && o.sha != pin.SHA256 || pin.Size > 0 && o.size != pin.Size {
				failures = append(failures, failure{o.url, errors.New("the source has another file"), 0})
				continue
			}
			pin.Size = o.size
			same = append(same, o.url)
		}
		if len(same) == 0 {
			return pin, allFailed(pin, failures)
		}
		return pin, d.File(ctx, same, path, pin, m(pin.Size))
	}
	// Two servers may have different files, so nothing of one is continued with another.
	own := *d
	own.unnamed = true
	for _, o := range offers {
		f := lock.File{Name: name, Size: o.size}
		if err := os.Remove(own.partOf(path)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return pin, err
		}
		err := own.File(ctx, []string{o.url}, path, f, m(o.size))
		if err == nil || ctx.Err() != nil {
			return f, err
		}
		failures = append(failures, failure{o.url, err, 0})
	}
	return pin, allFailed(pin, failures)
}

type offer struct {
	url, sha string
	size     int64
}

// ask reads the first byte: some servers refuse HEAD, or answer it differently.
func (d *Fetcher) ask(ctx context.Context, u string) (o offer, err error) {
	o.url = u
	client := *d.Client
	read := func(h http.Header) {
		sha := strings.ToLower(strings.Trim(strings.TrimPrefix(h.Get("X-Linked-Etag"), "W/"), `"`))
		if raw, err := hex.DecodeString(sha); err == nil && len(raw) == 32 && o.sha == "" {
			o.sha = sha
		}
	}
	client.CheckRedirect = func(r *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("too many redirects")
		}
		if via[0].URL.Scheme == "https" && r.URL.Scheme != "https" {
			return errors.New("the source redirects to an unencrypted address")
		}
		// The hash is on the redirect to the storage, not on the storage's answer.
		read(r.Response.Header)
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return o, err
	}
	req.Header.Set("Range", "bytes=0-0")
	res, err := client.Do(req)
	if err != nil {
		return o, err
	}
	defer res.Body.Close()
	read(res.Header)
	switch {
	case strings.Contains(res.Header.Get("Content-Type"), "text/html"):
		return o, errors.New("the source sent a web page")
	case res.StatusCode == http.StatusOK:
		o.size = res.ContentLength
	case res.StatusCode == http.StatusPartialContent:
		_, total, _ := strings.Cut(res.Header.Get("Content-Range"), "/")
		o.size, _ = strconv.ParseInt(total, 10, 64)
	default:
		return o, errors.New("HTTP " + res.Status)
	}
	if o.size <= 0 {
		return o, fmt.Errorf("the source does not tell the size")
	}
	return o, nil
}

// with adds tokens. net/http drops the header when a redirect leaves the host.
func (d *Fetcher) with(tokens map[string]string) *Fetcher {
	if len(tokens) == 0 {
		return d
	}
	next := d.Client.Transport
	client := *d.Client
	client.Transport = authorized{next, tokens}
	out := *d
	out.Client = &client
	return &out
}

type authorized struct {
	next   http.RoundTripper
	tokens map[string]string
}

func (a authorized) RoundTrip(r *http.Request) (*http.Response, error) {
	if token := a.tokens[r.URL.Host]; token != "" && r.URL.Scheme == "https" {
		r = r.Clone(r.Context())
		r.Header.Set("Authorization", "Bearer "+token)
	}
	return a.next.RoundTrip(r)
}
