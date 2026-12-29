package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// UserFile is a model that the user chose by a link, e.g. a LoRA.
type UserFile struct {
	URLs   []string
	Path   string // below the model folder, e.g. loras/x.safetensors
	SHA256 string // when the app knows it
	Tokens map[string]string
	// Progress may be nil.
	Progress func(fetch.Progress)
}

type FetchedFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
	// Verified: the content is what the app or the source's published hash says. When
	// false, the app should tell the user.
	Verified bool `json:"verified"`
}

// FetchModel puts a file of the user's choice into the model folder. It counts as the
// user's own: cleaning never offers it, and moving takes it along only when asked.
func (s *Store) FetchModel(ctx context.Context, o UserFile) (*FetchedFile, error) {
	if err := lock.CheckPath(o.Path); err != nil {
		return nil, err
	}
	want := lock.File{SHA256: strings.ToLower(o.SHA256)}
	if raw, err := hex.DecodeString(want.SHA256); err != nil || len(raw) != 0 && len(raw) != 32 {
		return nil, fault.New("request.invalid", nil, "not a SHA-256: %q", o.SHA256)
	}
	urls, err := s.userURLs(o.URLs)
	if err != nil {
		return nil, err
	}
	meter := func(total int64) *fetch.Meter { return fetch.NewMeter(o.Progress, fetch.Progress{BytesTotal: total}) }
	waiting := func() { meter(0).Stage("waiting", "") }
	layout, err := s.lock(ctx, "layout", false, waiting)
	if err != nil {
		return nil, err
	}
	defer layout.Release()
	// The name alone decides who writes it, wherever the folder is.
	name := sha256.Sum256([]byte(strings.ToLower(o.Path)))
	l, err := s.lock(ctx, "component-"+hex.EncodeToString(name[:16]), true, waiting)
	if err != nil {
		return nil, err
	}
	defer l.Release()
	s.mu.RLock()
	defer s.mu.RUnlock()
	folder, err := s.receiving(ctx, Models)
	if err != nil {
		return nil, err
	}
	path := filepath.Join(folder, filepath.FromSlash(o.Path))
	if info, err := os.Stat(path); err == nil {
		m := meter(info.Size())
		m.Stage("verify", filepath.Base(path))
		sha, err := hashFile(ctx, path)
		if err != nil {
			return nil, err
		}
		if want.SHA256 != "" && sha != want.SHA256 {
			return nil, fault.New("file.wrong", map[string]any{"path": path}, "%s is another file", path)
		}
		return &FetchedFile{path, info.Size(), sha, want.SHA256 != ""}, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	f, err := s.fetcher.Unpinned(ctx, urls, path, want, o.Tokens, meter)
	if err != nil {
		return nil, err
	}
	out := &FetchedFile{path, f.Size, f.SHA256, f.SHA256 != ""}
	if !out.Verified {
		if out.SHA256, err = hashFile(ctx, path); err != nil {
			return nil, err
		}
	}
	return out, s.record(ctx, path, out.SHA256, false)
}

// userURLs checks the addresses and sends those of Hugging Face to the mirrors too.
func (s *Store) userURLs(list []string) ([]string, error) {
	mirrors, err := s.Mirrors()
	if err != nil {
		return nil, err
	}
	var out []string
	for _, address := range list {
		u, err := url.Parse(address)
		if err != nil || u.Hostname() == "" || u.User != nil || u.Scheme != "https" && !(u.Scheme == "http" && loopback(u.Hostname())) {
			return nil, fault.New("mirror.invalid", map[string]any{"address": address}, "use an https:// address without credentials")
		}
		if rest, ok := strings.CutPrefix(address, huggingFace); ok {
			if mirrors.Models != "" && !strings.HasSuffix(mustHost(mirrors.Models), "modelscope.cn") {
				out = append(out, mirrors.Models+rest)
				continue
			}
			out = append(out, huggingFaceMirror+rest)
		}
		out = append(out, address)
	}
	if len(out) == 0 {
		return nil, fault.New("request.invalid", nil, "no address")
	}
	return out, nil
}

func mustHost(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return u.Hostname()
}
