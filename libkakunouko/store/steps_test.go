package store

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// snapshot is a folder in memory: a move is tried again and again from the same state.
type snapshot map[string]entry

type entry struct {
	info fs.FileInfo
	data string // the content, or where a link leads
}

func snap(t *testing.T, top string) snapshot {
	t.Helper()
	out := snapshot{}
	check(t, filepath.WalkDir(top, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := d.Info()
		e := entry{info: info}
		if err == nil && d.Type().IsRegular() {
			var data []byte
			data, err = os.ReadFile(path)
			e.data = string(data)
		} else if err == nil && d.Type()&fs.ModeSymlink != 0 {
			e.data, err = os.Readlink(path)
		}
		out[path] = e
		return err
	}))
	return out
}

func (s snapshot) restore(t *testing.T, top string) {
	t.Helper()
	check(t, os.RemoveAll(top))
	var links []string // Come last: Windows makes other links for folders, so it has to see them.
	for _, path := range slices.Sorted(maps.Keys(s)) {
		e := s[path]
		switch {
		case e.info.IsDir():
			check(t, os.Mkdir(path, 0o755))
		case e.info.Mode()&fs.ModeSymlink != 0:
			links = append(links, path)
		default:
			check(t, os.WriteFile(path, []byte(e.data), e.info.Mode().Perm()))
			check(t, os.Chtimes(path, e.info.ModTime(), e.info.ModTime()))
		}
	}
	for _, path := range links {
		check(t, os.Symlink(s[path].data, path))
	}
}

// killAt ends the process at one step, in the middle where a step has one.
func killAt(step int) func(string, ...string) error {
	n := 0
	return func(change string, paths ...string) error {
		if n++; n < step {
			return nil
		}
		switch change {
		case "remove all":
			i := 0
			filepath.WalkDir(paths[0], func(path string, d fs.DirEntry, err error) error {
				if i++; err == nil && !d.IsDir() && i%2 == 0 {
					os.Remove(path)
				}
				return nil
			})
		case "time", "sync": // What is not synced may be lost.
			if info, err := os.Stat(paths[0]); err == nil && change == "time" {
				os.Truncate(paths[0], info.Size()/2)
			}
		}
		os.Exit(9)
		return nil
	}
}

// moved is what a user may have in the folders, and what has to be there after anything.
type moved struct {
	*world
	kind     string
	from, to string
	want     map[string]string // below the folder
	links    []string
}

func newMoved(t *testing.T, kind string) *moved {
	w := newWorld(t)
	chosen := pin("chosen.bin", []byte("chosen by the user"))
	w.lock.Components = append(w.lock.Components, lock.Component{ID: "chosen", Version: "1", Platform: lock.Any, Kind: lock.Model, License: "x", Path: "chosen.bin",
		Files: []lock.File{chosen}, Sources: []lock.Source{{Type: "huggingface", Repo: "o/r", Revision: strings.Repeat("b", 40), File: "chosen.bin"}}})
	w.lock.Features = append(w.lock.Features, lock.Feature{ID: "chosen", Components: []string{"chosen"}})
	m := &moved{world: w, kind: kind, from: filepath.Join(w.home, "models"), to: filepath.Join(w.home, "new", "place"), want: map[string]string{}}
	s := w.open("one")
	defer s.Close()
	put(t, filepath.Join(m.from, "mine", "c.bin"), "chosen by the user")
	check(t, s.ChooseFile(ctx, "chosen", filepath.Join(m.from, "mine", "c.bin")))
	w.install(s, InstallOptions{})
	check(t, s.Install(ctx, "chosen", InstallOptions{}))
	if kind == Components {
		m.from = filepath.Join(w.home, "root", "components")
		put(t, filepath.Join(m.from, ".downloads", "0123456789abcdef", "x.part"), "cache")
	} else {
		put(t, filepath.Join(m.from, "loras", "a.bin"), "a")
		check(t, os.Link(filepath.Join(m.from, "loras", "a.bin"), filepath.Join(m.from, "loras", "b.bin")))
		err := os.Symlink(filepath.Join("..", "loras", "a.bin"), filepath.Join(m.from, "mine", "relative"))
		if err == nil || runtime.GOOS != "windows" { // Where links need a privilege, it goes without.
			check(t, err)
			check(t, os.Symlink(filepath.Join(m.from, "loras"), filepath.Join(m.from, "full")))
			m.links = []string{filepath.Join("mine", "relative"), "full"}
		}
	}
	for path, e := range snap(t, m.from) {
		rel, _ := filepath.Rel(m.from, path)
		if e.info.Mode().IsRegular() && e.info.Name() != markerName && !strings.HasPrefix(rel, ".downloads") {
			m.want[rel] = e.data
		}
	}
	return m
}

// opened gives a store that is closed at the end of the test at the latest: Windows does
// not remove a folder with an open lock.
func (m *moved) opened(t *testing.T) *Store {
	t.Helper()
	s, err := Open(ctx, Options{Root: filepath.Join(m.home, "root"), Models: filepath.Join(m.home, "models"), Lock: m.lock, Version: "1", Fetcher: m.fetcher})
	check(t, err)
	t.Cleanup(s.Close)
	return s
}

// found checks that nothing is lost and every tool finds what it needs.
func (m *moved) found(t *testing.T) {
	t.Helper()
	for rel, want := range m.want {
		a, errA := os.ReadFile(filepath.Join(m.from, rel))
		b, errB := os.ReadFile(filepath.Join(m.to, rel))
		if !(errA == nil && string(a) == want) && !(errB == nil && string(b) == want) {
			t.Errorf("%s is lost: %v, %v", rel, errA, errB)
		}
	}
	for _, rel := range m.links {
		_, errA := os.Stat(filepath.Join(m.from, rel))
		_, errB := os.Stat(filepath.Join(m.to, rel))
		if errA != nil && errB != nil {
			t.Errorf("the link %s leads nowhere: %v, %v", rel, errA, errB)
		}
	}
	s := m.opened(t)
	defer s.Close()
	if path, err := s.Path("chosen"); err != nil {
		t.Errorf("the chosen file is at %s, %v", path, err)
	}
	old := m.t
	m.t = t
	m.ready(s)
	m.t = old
}

// arrived checks that a move came to its end.
func (m *moved) arrived(t *testing.T, at, old string) {
	t.Helper()
	got := map[string]string{}
	for path, e := range snap(t, at) {
		rel, _ := filepath.Rel(at, path)
		if e.info.Mode().IsRegular() && rel != markerName && !strings.HasPrefix(rel, "."+markerName+"-") && !strings.HasPrefix(rel, ".downloads") {
			got[rel] = e.data
		}
	}
	if !maps.Equal(got, m.want) {
		t.Errorf("in %s: %v", at, slices.Sorted(maps.Keys(got)))
	}
	for _, rel := range m.links {
		if _, err := os.Stat(filepath.Join(at, rel)); err != nil {
			t.Error(err)
		}
	}
	if exists(old) { // Empty folders may be left.
		if left := tree(t, old); len(left) > 0 {
			t.Errorf("still in %s: %v", old, left)
		}
	}
	s := m.opened(t)
	defer s.Close()
	v, err := s.settings()
	check(t, err)
	if len(v.places[m.kind]) != 1 || len(v.moving) != 0 {
		t.Errorf("settings = %+v", v)
	}
	if m.kind == Models && !inside(at, v.files[m.lock.Components[2].Files[0].SHA256]) {
		t.Errorf("chosen = %v", v.files)
	}
}

func TestMoveEndsAtEveryStep(t *testing.T) {
	defer func(f func(string, ...string) error) { osfs.Before = f }(osfs.Before)
	eachMove(t, func(t *testing.T) {
		near := ""
		if sameDisk(t.TempDir(), t.TempDir()) {
			near = "1"
		}
		for _, kind := range []string{Models, Components} {
			t.Run(kind, func(t *testing.T) {
				m := newMoved(t, kind)
				start := snap(t, m.home)
				move := func(to string) error {
					s := m.opened(t)
					defer s.Close()
					return s.MoveLocation(ctx, kind, to, MoveOptions{Own: true})
				}
				// In every state that something ended in, the same move again and one back finish.
				follow := func(t *testing.T) {
					t.Helper()
					osfs.Before = func(string, ...string) error { return nil }
					m.found(t)
					state := snap(t, m.home)
					check(t, move(m.to))
					m.found(t)
					m.arrived(t, m.to, m.from)
					state.restore(t, m.home)
					check(t, move(m.from))
					m.found(t)
					if s := m.opened(t); s != nil {
						v, err := s.settings()
						check(t, err)
						if v.places[kind][0].Path == m.from && len(v.places[kind]) == 1 && len(v.moving) == 0 {
							// Ended before the switch: the copies there are nobody's yet.
							check(t, os.RemoveAll(m.to))
						}
						s.Close()
					}
					m.arrived(t, m.from, m.to)
				}

				var steps []string
				osfs.Before = func(change string, paths ...string) error {
					steps = append(steps, change+" "+strings.TrimPrefix(paths[0], m.home))
					return nil
				}
				s := m.opened(t)
				steps = nil
				check(t, s.MoveLocation(ctx, kind, m.to, MoveOptions{Own: true}))
				s.Close()
				all := steps
				osfs.Before = func(string, ...string) error { return nil }
				m.arrived(t, m.to, m.from)
				m.found(t)
				t.Logf("%d steps: %s", len(all), strings.Join(all, "\n"))

				run := func(name string, n int, end func(t *testing.T)) {
					t.Run(fmt.Sprintf("%s %d %s", name, n, strings.ReplaceAll(all[n-1], "/", "_")), func(t *testing.T) {
						start.restore(t, m.home)
						end(t)
						follow(t)
					})
				}
				for n := 1; n <= len(all); n++ {
					run("killed", n, func(t *testing.T) {
						c := m.child("STORE_TEST_MOVE="+m.to, "STORE_TEST_NEAR="+near, "STORE_TEST_KIND="+kind, fmt.Sprintf("STORE_TEST_STEP=%d", n))
						c.Stderr = nil
						var exit *exec.ExitError
						if err := c.Run(); !errors.As(err, &exit) || exit.ExitCode() != 9 {
							t.Fatalf("it ended with %v", err)
						}
					})
					for name, lasting := range map[string]bool{"failed once": false, "failed for good": true} {
						run(name, n, func(t *testing.T) {
							s, i := m.opened(t), 0
							osfs.Before = func(string, ...string) error {
								if i++; i == n || lasting && i > n {
									return errors.New("the disk does not answer")
								}
								return nil
							}
							s.MoveLocation(ctx, kind, m.to, MoveOptions{Own: true})
							s.Close()
						})
					}
				}
			})
		}
	})
}

// A power cut takes what was not synced: a copy, its name, or the settings that name it.
func TestMoveSyncsBeforeTheOriginalsGo(t *testing.T) {
	defer func(f func(string, ...string) error) { osfs.Before = f }(osfs.Before)
	eachMove(t, func(t *testing.T) {
		near := sameDisk(t.TempDir(), t.TempDir())
		for _, kind := range []string{Models, Components} {
			m := newMoved(t, kind)
			s := m.opened(t)
			dirty := map[string]bool{} // files, and folders with new names
			clean := func(what string) {
				if len(dirty) > 0 {
					t.Errorf("%s, but not on the disk yet: %v", what, slices.Sorted(maps.Keys(dirty)))
				}
			}
			osfs.Before = func(change string, paths ...string) error {
				path := paths[0]
				switch change {
				case "create", "time":
					dirty[path], dirty[filepath.Dir(path)] = true, true
				case "link", "mkdir":
					dirty[filepath.Dir(path)] = true
				case "sync", "sync folder":
					delete(dirty, path)
				case "rename":
					for file := range maps.Clone(dirty) {
						if inside(path, file) {
							t.Errorf("%s was renamed before %s was synced", path, file)
						}
					}
					dirty[filepath.Dir(paths[1])] = true
				case "replace":
					if filepath.Base(path) == "settings.json" {
						clean("the settings change")
					}
				case "remove", "remove all":
					if !near && inside(m.from, path) {
						clean(path + " goes")
					}
				}
				return nil
			}
			check(t, s.MoveLocation(ctx, kind, m.to, MoveOptions{Own: true}))
			s.Close()
			osfs.Before = func(string, ...string) error { return nil }
			m.arrived(t, m.to, m.from)
		}
	})
}
