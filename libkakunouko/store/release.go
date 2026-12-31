package store

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/release"
)

type ReleaseOptions struct {
	// URLs of the record, tried in order. Whoever answers there decides what gets
	// installed, so they belong to the maker of the app: never a public mirror.
	URLs    []string
	Channel string
	Target  string // e.g. windows-x64-nsis, "" when this install cannot update itself
	Current string
	// MaxAge accepts an answer this old without asking again.
	MaxAge time.Duration
}

type ReleaseInfo struct {
	Update  *release.Update  `json:"update"`
	Notices []release.Notice `json:"notices"`
	// Previous is an older version that this install can go back to, or nil.
	Previous  *release.Update `json:"previous"`
	CheckedAt time.Time       `json:"checked_at"`
}

type lastRelease struct {
	Schema    int       `json:"schema_version"`
	CheckedAt time.Time `json:"checked_at"`
	Record    string    `json:"record"` // as it came, so that it is checked again when read
}

// CheckRelease asks whether there is a newer version. Being offline is an ordinary
// error the app keeps quiet about.
func (s *Store) CheckRelease(ctx context.Context, o ReleaseOptions) (*ReleaseInfo, error) {
	l, err := s.lock(ctx, "release-"+s.app.App, true, nil)
	if err != nil {
		return nil, err
	}
	defer l.Release()
	file := s.file(filepath.Join("releases", s.app.App+"-"+filepath.Base(o.Channel)+".json"))
	last, err := readLast(file)
	if err != nil {
		return nil, err
	}
	mirrors, err := s.Mirrors()
	if err != nil {
		return nil, err
	}
	answer := func(r *release.Record, at time.Time) (*ReleaseInfo, error) {
		u, err := r.Update(o.Current, o.Target)
		if err != nil {
			return nil, err
		}
		if u != nil && u.File != nil {
			u.File.URLs = releaseURLs(*u.File, mirrors)
		}
		info := &ReleaseInfo{Update: u, Notices: r.Current(time.Now()), CheckedAt: at}
		if p := r.Previous; p != nil {
			f, ok := p.Files[o.Target]
			if order, err := release.Compare(p.Version, o.Current); ok && err == nil && order < 0 {
				f.URLs = releaseURLs(f, mirrors)
				info.Previous = &release.Update{Version: p.Version, File: &f}
			}
		}
		return info, nil
	}
	if age := time.Since(last.CheckedAt); o.MaxAge > 0 && age >= 0 && age < o.MaxAge {
		if r, err := release.Read([]byte(last.Record), s.app.App, o.Channel); err == nil {
			return answer(r, last.CheckedAt)
		}
	}
	// The whole check ends in time for an app that is closing.
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var details []string
	invalid := false
	for _, address := range o.URLs {
		data, err := s.read(ctx, address)
		if err == nil {
			var r *release.Record
			if r, err = release.Read(data, s.app.App, o.Channel); err == nil {
				now := time.Now().UTC()
				if err := osfs.WriteJSON(context.WithoutCancel(ctx), file, lastRelease{1, now, string(data)}); err != nil {
					return nil, err
				}
				return answer(r, now)
			}
			invalid = true
		}
		details = append(details, err.Error())
	}
	if invalid {
		return nil, fault.New("release.invalid", nil, "%s", strings.Join(details, "; "))
	}
	return nil, fault.New("release.unreachable", map[string]any{"sources": details}, "%s", strings.Join(details, "; "))
}

// releaseURLs lists where an installer can come from. Those on GitHub go through the
// mirrors like every other GitHub file.
func releaseURLs(f release.File, m Mirrors) []string {
	var out []string
	for _, address := range f.URLs {
		if !strings.HasPrefix(address, "https://github.com/") {
			out = append(out, address)
		} else if m.Packs != "" {
			out = append(out, m.Packs+url.PathEscape(f.Name))
		} else {
			out = append(out, viaGitHub(address)...)
		}
	}
	return out
}

func readLast(file string) (last lastRelease, err error) {
	fields, err := readFields(file)
	if err != nil || len(fields) == 0 {
		return last, err
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return last, err
	}
	if err := json.Unmarshal(data, &last); err != nil {
		return last, fault.New("store.damaged", map[string]any{"file": file}, "%s: %w", file, err)
	}
	return last, nil
}

func (s *Store) read(ctx context.Context, address string) ([]byte, error) {
	u, err := url.Parse(address)
	if err != nil {
		return nil, err
	}
	if !release.Secure(u) {
		return nil, errors.New(u.Host + ": the release record must come over https")
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	client := *s.fetcher.Client
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if !release.Secure(req.URL) || len(via) > 5 {
			return errors.New(req.URL.Host + ": refused to follow this redirect")
		}
		return nil
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New(u.Host + ": HTTP " + res.Status)
	}
	return io.ReadAll(io.LimitReader(res.Body, 2*release.MaxBytes))
}
