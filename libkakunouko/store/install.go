package store

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
	"github.com/SlassGear/kakunouko/libkakunouko/unpack"
)

// Public mirrors that pass GitHub release files on, tried before GitHub itself, which
// is slow or blocked in China.
var githubMirrors = []string{"https://edgeone.gh-proxy.com/", "https://hk.gh-proxy.com/"}

const (
	huggingFace       = "https://huggingface.co/"
	huggingFaceMirror = "https://hf-mirror.com/"
)

type InstallOptions struct {
	// Repair hashes everything and fetches again what is damaged.
	Repair bool
	// Replace also takes the place of damaged models that the user put there or changed.
	// Those get another name.
	Replace  bool
	Progress func(fetch.Progress)
}

type install struct {
	*Store
	InstallOptions
	step, steps int
}

func (i *install) meter(c lock.Component, total int64) *fetch.Meter {
	return fetch.NewMeter(i.Progress, fetch.Progress{Component: c.ID, BytesTotal: total, Step: i.step, Steps: i.steps})
}

// Install fetches what a feature is missing. Cancelling keeps what was downloaded.
func (s *Store) Install(ctx context.Context, feature string, o InstallOptions) error {
	list, err := s.app.Select(feature, s.platform)
	if err != nil {
		return err
	}
	job := &install{s, o, 0, len(list)}
	layout, err := s.lock(ctx, "layout", false, func() { job.meter(lock.Component{}, 0).Stage("waiting", "") })
	if err != nil {
		return err
	}
	defer layout.Release()
	if err := s.note(ctx); err != nil {
		return err
	}
	for _, c := range list {
		job.step++
		if err := job.component(ctx, c); err != nil {
			return err
		}
	}
	return nil
}

func (i *install) component(ctx context.Context, c lock.Component) error {
	// One process at a time per component. The next one finds it ready.
	l, err := i.lock(ctx, "component-"+c.Digest()[:32], true, func() { i.meter(c, 0).Stage("waiting", "") })
	if err != nil {
		return err
	}
	defer l.Release()
	v, err := i.view()
	if err != nil {
		return err
	}
	v.tidy(ctx, c)
	st := v.status(c)
	if st.State == Offline {
		return offline(v.away(c))
	}
	if c.Kind == lock.Model {
		return i.model(ctx, c, st, v)
	}
	return i.pack(ctx, c, st, v)
}

// tidy deletes what a run left that was killed while it replaced a pack, once the pack is
// ready, and gives others their files back. The caller holds the lock of the component.
// What cannot be deleted now is left for the next run.
func (v *view) tidy(ctx context.Context, c lock.Component) {
	if c.Kind != lock.Pack {
		return
	}
	state, folder := v.pack(c)
	if state != Ready {
		return
	}
	files, err := packFiles(folder)
	for _, p := range v.places[Components] {
		if working := stagingOf(p.Path, c); p.online() && exists(working) {
			os.RemoveAll(filepath.Join(working, "pack"))
			if err == nil {
				giveBack(ctx, working, filepath.Join(p.Path, c.Folder()), files, true)
			}
			os.Remove(working) // Only if it is empty.
		}
	}
}

func stagingOf(folder string, c lock.Component) string {
	return filepath.Join(folder, ".staging-"+c.Folder())
}

func (i *install) model(ctx context.Context, c lock.Component, st Status, v *view) error {
	f := c.Files[0]
	if st.State == Unverified || st.State == Ready && i.Repair {
		m := i.meter(c, f.Size)
		m.Stage("verify", filepath.Base(st.Path))
		err := fetch.Verify(ctx, st.Path, f, m)
		if err == nil {
			return i.record(ctx, st.Path, f.SHA256, v.installed(st.Path))
		}
		if !fetch.WrongContent(err) {
			return err
		}
		st.State = Damaged
	}
	agreed := func(path string) error {
		ours := v.installed(path)
		if i.Replace || i.Repair && ours {
			return nil
		}
		return fault.New("file.wrong", map[string]any{"path": path, "component": c.ID, "installed": ours},
			"%s is not the pinned version of %s", path, c.ID)
	}
	switch st.State {
	case Ready:
		return nil
	case Damaged:
		if err := agreed(st.Path); err != nil {
			return err
		}
	}
	folder, err := i.receiving(ctx, Models)
	if err != nil {
		return err
	}
	if limit := osfs.MaxFile(folder); limit > 0 && f.Size > limit {
		return fault.New("location.fileTooLarge", map[string]any{"folder": folder, "limit": limit}, "%s cannot hold %s", folder, f.Name)
	}
	path := downloadPath(folder, c, f)
	if exists(path) { // The damaged one may be another, in a folder that is only read.
		if err := agreed(path); err != nil {
			return err
		}
	}
	fetcher := *i.fetcher
	fetcher.Clear = func() error {
		if !exists(path) {
			return nil
		}
		if v.installed(path) {
			return osfs.WhenAllowed(ctx, filepath.Dir(path), func() error { return os.Remove(path) })
		}
		if err := agreed(path); err != nil {
			return err
		}
		ext := filepath.Ext(path)
		return rename(ctx, path, osfs.FreeName(strings.TrimSuffix(path, ext)+"-replaced", ext))
	}
	if err := fetcher.File(ctx, i.urls(c, f, v.mirrors), path, f, i.meter(c, f.Size)); err != nil {
		return err
	}
	if st.State == Damaged && st.Chosen { // The file stays, wherever it is, but is not used any more.
		if err := i.ChooseFile(ctx, c.ID, ""); err != nil {
			return err
		}
	}
	return i.record(ctx, path, f.SHA256, true)
}

// installed reports a model that we put there, as long as size and time are those that we left.
// Otherwise somebody wrote it since, perhaps on purpose, and has to agree.
func (v *view) installed(path string) bool {
	known := v.verified[path]
	info, err := os.Stat(path)
	return err == nil && known.Installed && known.matches(info)
}

func (i *install) pack(ctx context.Context, c lock.Component, st Status, v *view) error {
	adopted := ""
	if st.State == Ready {
		if !i.Repair {
			return nil
		}
		list := filepath.Join(st.Path, filesName)
		if st.Path == v.adopted[c.Folder()] {
			adopted, list = st.Path, i.contentList(c)
		}
		ok, err := i.intact(ctx, c, st.Path, list)
		if err != nil || ok {
			return err
		}
	}
	folder, err := i.receiving(ctx, Components)
	if err != nil {
		return err
	}
	if err := osfs.NeedSpace(folder, st.Download+unpackedSize(c)); err != nil {
		return err
	}
	if _, err := os.Lstat(filepath.Join(folder, c.Folder())); err == nil {
		// Ask before the download, not only after it.
		if err := i.alone(ctx, useWait, i.Progress, func(context.Context) error { return nil }); err != nil {
			return err
		}
	}
	m := i.meter(c, c.Size())
	var parts []string
	for _, f := range c.Files {
		path := downloadPath(folder, c, f)
		parts = append(parts, path)
		if _, err := os.Stat(path); err == nil {
			m.Stage("verify", f.Name)
			before := m.Done()
			err := fetch.Verify(ctx, path, f, m)
			if err == nil {
				continue
			}
			if !fetch.WrongContent(err) {
				return err
			}
			m.Add(before - m.Done())
			if err := os.Remove(path); err != nil {
				return err
			}
		}
		if err := i.fetcher.File(ctx, i.urls(c, f, v.mirrors), path, f, m); err != nil {
			return err
		}
	}
	if err := i.unpack(ctx, c, parts, folder, adopted); err != nil {
		return err
	}
	// Only our own cache.
	return os.RemoveAll(filepath.Join(folder, ".downloads", c.Digest()[:16]))
}

func unpackedSize(c lock.Component) int64 {
	if c.UnpackedSize > 0 {
		return c.UnpackedSize
	}
	return 2 * c.Size()
}

// contentList is where the files of a pack are listed after an older install was compared
// with it. That folder is not ours to write into.
func (s *Store) contentList(c lock.Component) string {
	return s.file(filepath.Join("adopted", c.Folder()+".json"))
}

// unpack puts a pack in its place, unless adopted turns out to hold all of it.
func (i *install) unpack(ctx context.Context, c lock.Component, parts []string, folder, adopted string) error {
	working := stagingOf(folder, c)
	top := filepath.Join(working, "pack")
	// We hold the lock, so this is left from a run that ended early. What else is here was
	// in place before, with the files of others. It waits for the new one.
	if err := remove(ctx, top); err != nil {
		return err
	}
	defer func(top string) {
		remove(context.WithoutCancel(ctx), top)
		os.Remove(working) // Only if it is empty.
	}(top)
	if err := os.MkdirAll(top, 0o755); err != nil {
		return err
	}
	m := i.meter(c, c.Size())
	m.Stage("unpack", "")
	files, err := unpack.Extract(ctx, c.Format, parts, top, m)
	if err != nil {
		return err
	}
	if !complete(c, top) {
		// Archives unpack either flat or inside one top-level folder.
		entries, err := os.ReadDir(top)
		if err != nil {
			return err
		}
		if len(entries) == 1 && entries[0].IsDir() {
			name := entries[0].Name()
			top = filepath.Join(top, name)
			for n := range files {
				files[n].Path = strings.TrimPrefix(files[n].Path, name+"/")
			}
		}
		if !complete(c, top) {
			return fault.New("pack.incomplete", map[string]any{"component": c.ID}, "%s lacks files it should have", c.ID)
		}
	}
	list := map[string]any{"schema_version": 1, "files": files}
	if adopted != "" {
		m.Stage("verify", "")
		if ok, err := covers(ctx, adopted, top, full, nil); err != nil {
			return err
		} else if err := osfs.WriteJSON(ctx, i.contentList(c), list); err != nil || ok {
			return err
		}
	}
	if err := osfs.WriteJSON(ctx, filepath.Join(top, filesName), list); err != nil {
		return err
	}
	receipt := map[string]any{"schema_version": 1, "id": c.ID, "version": c.Version, "digest": c.Digest()}
	if err := osfs.WriteJSON(ctx, filepath.Join(top, receiptName), receipt); err != nil {
		return err
	}
	target := filepath.Join(folder, c.Folder())
	if _, err := os.Lstat(target); errors.Is(err, os.ErrNotExist) {
		if err := osfs.WhenAllowed(ctx, folder, func() error { return os.Rename(top, target) }); err != nil {
			return err
		}
		return giveBack(context.WithoutCancel(ctx), working, target, files, true)
	}
	// Programs may run from the damaged one. It goes aside in one step and is deleted
	// later, so that the others wait only for a moment.
	err = i.alone(ctx, useWait, i.Progress, func(ctx context.Context) error {
		aside := osfs.FreeName(filepath.Join(working, "old"), "")
		if err := osfs.WhenAllowed(ctx, folder, func() error { return os.Rename(target, aside) }); err != nil {
			return err
		}
		err := osfs.WhenAllowed(ctx, folder, func() error { return os.Rename(top, target) })
		if err != nil {
			return errors.Join(err, os.Rename(aside, target))
		}
		return giveBack(ctx, working, target, files, false)
	})
	if err != nil {
		return err
	}
	return giveBack(context.WithoutCancel(ctx), working, target, files, true)
}

// intact hashes every file of a pack. Files a program added are left out.
func (i *install) intact(ctx context.Context, c lock.Component, folder, list string) (bool, error) {
	files, err := listed(list)
	if err != nil {
		return false, nil // No usable list: install it again.
	}
	var total int64
	for _, f := range files {
		total += f.Size
	}
	m := i.meter(c, total)
	m.Stage("verify", "")
	for _, f := range files {
		err := fetch.Verify(ctx, filepath.Join(folder, filepath.FromSlash(f.Path)), lock.File{Size: f.Size, SHA256: f.SHA256}, m)
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		if fetch.WrongContent(err) || errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
	}
	return true, nil
}

func remove(ctx context.Context, folder string) error {
	return osfs.WhenAllowed(ctx, filepath.Dir(folder), func() error { return osfs.RemoveAll(folder) })
}

// urls lists where f can come from, in order. The hash decides what is accepted.
func (s *Store) urls(c lock.Component, f lock.File, m Mirrors) []string {
	if c.Kind == lock.Pack && m.Packs != "" {
		return []string{m.Packs + url.PathEscape(f.Name)}
	}
	if c.Kind == lock.Model && m.Models != "" {
		kind := "huggingface"
		if u, err := url.Parse(m.Models); err == nil && strings.HasSuffix(u.Hostname(), "modelscope.cn") {
			kind = "modelscope"
		}
		if n := slices.IndexFunc(c.Sources, func(s lock.Source) bool { return s.Type == kind }); n >= 0 {
			src := c.Sources[n]
			return []string{fmt.Sprintf("%s%s/resolve/%s/%s", m.Models, src.Repo, src.Revision, src.File)}
		}
	}
	var out []string
	for _, src := range c.Sources {
		address := src.URL(f)
		switch src.Type {
		case "github":
			out = append(out, viaGitHub(address)...)
			continue
		case "huggingface":
			out = append(out, huggingFaceMirror+strings.TrimPrefix(address, huggingFace))
		}
		out = append(out, address)
	}
	return out
}

func viaGitHub(address string) []string {
	var out []string
	for _, mirror := range githubMirrors {
		out = append(out, mirror+address)
	}
	return append(out, address)
}
