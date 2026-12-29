package store

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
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
	// URLs are copies of the signed record, tried in order. The signature decides.
	URLs    []string
	Keys    map[string]string // id: base64 of a raw Ed25519 public key, built into the app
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
	Sequence  int64     `json:"sequence"`
	CheckedAt time.Time `json:"checked_at"`
	Record    string    `json:"record"` // as signed, so that it is checked again when read
}

// CheckRelease asks whether there is a newer version. Being offline is an ordinary
// error the app keeps quiet about.
func (s *Store) CheckRelease(ctx context.Context, o ReleaseOptions) (*ReleaseInfo, error) {
	keys := map[string]ed25519.PublicKey{}
	for id, text := range o.Keys {
		key, err := base64.StdEncoding.DecodeString(text)
		if err != nil || len(key) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("key %s is not an Ed25519 public key", id)
		}
		keys[id] = key
	}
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
	opt := release.Options{Keys: keys, App: s.app.App, Channel: o.Channel, LastSequence: last.Sequence}
	answer := func(r *release.Record, at time.Time) (*ReleaseInfo, error) {
		u, err := r.Update(o.Current, o.Target)
		if err != nil {
			return nil, err
		}
		info := &ReleaseInfo{Update: u, Notices: r.Current(time.Now()), CheckedAt: at}
		if p := r.Previous; p != nil {
			f, ok := p.Files[o.Target]
			if order, err := release.Compare(p.Version, o.Current); ok && err == nil && order < 0 {
				info.Previous = &release.Update{Version: p.Version, File: &f}
			}
		}
		return info, nil
	}
	if age := time.Since(last.CheckedAt); o.MaxAge > 0 && age >= 0 && age < o.MaxAge {
		if r, err := release.Read([]byte(last.Record), opt); err == nil {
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
			if r, err = release.Read(data, opt); err == nil {
				now := time.Now().UTC()
				if err := osfs.WriteJSON(context.WithoutCancel(ctx), file, lastRelease{1, r.Sequence, now, string(data)}); err != nil {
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
	return nil, fault.New("network.allFailed", map[string]any{"sources": details}, "%s", strings.Join(details, "; "))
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
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback(u.Hostname())) {
		return nil, errors.New(u.Host + ": the release record must come over https")
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	res, err := s.fetcher.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New(u.Host + ": HTTP " + res.Status)
	}
	return io.ReadAll(io.LimitReader(res.Body, 2*release.MaxBytes))
}
