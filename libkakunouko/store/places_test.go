package store

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// A working name may hold the only copy when a rename came back after a power cut.
func TestMoveKeepsTheOnlyCopyUnderAWorkingName(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		for _, kind := range []string{Models, Components} {
			m := newMoved(t, kind)
			lost := put(t, filepath.Join(m.from, ".moving-pack-1", "x"), "only copy")
			old := put(t, filepath.Join(m.from, ".moving-old-pack-2", "x"), "only copy")
			if kind == Models {
				lost = put(t, filepath.Join(m.from, "loras", ".moving-gone.bin"), "only copy")
			}
			var known string
			for name := range m.want {
				known = name // One that has the real thing beside it.
			}
			spare := put(t, filepath.Join(m.from, filepath.Dir(known), ".moving-"+filepath.Base(known)), m.want[known][:1])
			s := m.opened(t)
			defer s.Close()
			check(t, s.MoveLocation(ctx, kind, m.to, MoveOptions{Own: true}))
			m.found(t)
			holds(t, lost, "only copy")
			holds(t, old, "only copy")
			if exists(spare) {
				t.Error("unfinished work stays")
			}
			if all, _ := s.Locations(); len(all[kind]) != 2 {
				t.Errorf("the old folder is not read: %+v", all[kind])
			}
		}
	})
}

func TestAKnownPlaceWhoseDiskIsAway(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	disk := filepath.Join(w.home, "disk")
	check(t, s.SetLocation(ctx, Models, disk, false, nil))
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "models"), true, nil))
	w.install(s, InstallOptions{})
	check(t, os.Rename(disk, disk+"-away"))
	check(t, os.Mkdir(disk, 0o755))
	_, err := s.CheckLocation(Models, disk)
	key(t, err, "location.offline")
	for _, to := range []string{disk, filepath.Join(disk, "below")} {
		key(t, s.MoveLocation(ctx, Models, to, MoveOptions{}), "location.offline")
		key(t, s.SetLocation(ctx, Models, to, true, nil), "location.offline")
		key(t, s.SetLocation(ctx, Models, to, false, nil), "location.offline")
	}
	key(t, s.ReadLocation(ctx, Models, disk, nil), "location.offline")
	if left, _ := os.ReadDir(disk); len(left) > 0 {
		t.Errorf("written to the wrong disk: %v", left)
	}
	w.ready(s)
}

func TestAReadOnlyPlaceWithAnEmptyMountPoint(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	folder := filepath.Join(w.home, "library")
	check(t, os.MkdirAll(filepath.Join(folder, "sub"), 0o755))
	check(t, os.WriteFile(filepath.Join(folder, "sub", "m.bin"), weights, 0o644))
	check(t, s.ReadLocation(ctx, Models, folder, nil))
	check(t, s.change(ctx, func(v *settings) error { v.places[Models][1].ID = ""; return nil })) // As of a read-only one.
	w.install(s, InstallOptions{})
	check(t, os.Rename(folder, folder+"-away"))
	check(t, os.Mkdir(folder, 0o755))
	if got := states(t, s); got[1] != Offline {
		t.Errorf("state = %v", got[1])
	}
	key(t, s.Install(ctx, "all", InstallOptions{}), "location.offline")
	put(t, filepath.Join(folder, "other.bin"), "x") // It is there, and the model was deleted.
	if got := states(t, s); got[1] != Missing {
		t.Errorf("state = %v", got[1])
	}
}

func TestChangingLocationsWhileAnotherToolDownloads(t *testing.T) {
	old := useWait
	useWait = 500 * time.Millisecond
	defer func() { useWait = old }()
	w := newWorld(t)
	s, other := w.open("one"), w.open("two")
	place := filepath.Join(w.home, "place")
	check(t, s.SetLocation(ctx, Models, place, false, nil))
	downloading, err := other.lock(ctx, "layout", false, nil)
	check(t, err)
	defer downloading.Release()
	done := make(chan error, 1)
	waited := false
	progress := func(p fetch.Progress) { waited = waited || p.Stage == "waiting" }
	run := func(want string, action func() error) {
		t.Helper()
		go func() { done <- action() }()
		select {
		case err := <-done:
			key(t, err, want)
		case <-time.After(10 * time.Second):
			t.Fatal("it waits for the download")
		}
	}
	run("", func() error { return s.SetLocation(ctx, Models, place, false, progress) }) // As tools do at every start.
	run("", func() error { return s.SetLocation(ctx, Models, filepath.Join(w.home, "more"), true, progress) })
	check(t, os.MkdirAll(filepath.Join(w.home, "read"), 0o755))
	run("", func() error { return s.ReadLocation(ctx, Models, filepath.Join(w.home, "read"), progress) })
	if waited {
		t.Error("nothing to wait for")
	}
	run("store.busy", func() error { return s.SetLocation(ctx, Models, filepath.Join(w.home, "only"), false, progress) })
	if !waited {
		t.Error("nobody is told why it takes long")
	}
}

func TestFirstUsersOfTheDefaultFolderAgree(t *testing.T) {
	w := newWorld(t)
	stores := []*Store{w.open("one"), w.open("two"), w.open("three")}
	rounds := 30
	if runtime.GOOS == "windows" {
		rounds = 5 // Each file in use there costs half a second.
	}
	for range rounds {
		check(t, os.RemoveAll(filepath.Join(w.home, "models")))
		check(t, os.Remove(filepath.Join(w.home, "root", "settings.json")))
		var all sync.WaitGroup
		for _, s := range stores {
			all.Add(1)
			go func() {
				defer all.Done()
				if _, err := s.receiving(ctx, Models); err != nil {
					t.Error(err)
				}
			}()
		}
		all.Wait()
		v, err := stores[0].settings()
		check(t, err)
		if !v.places[Models][0].online() {
			t.Fatal("the folder has the marker of another first use")
		}
	}
}

func TestSyncingAFolderThatIsGone(t *testing.T) {
	if err := osfs.SyncFolders([]string{filepath.Join(t.TempDir(), "none")}); osfs.SyncsFolders && !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("got %v", err)
	}
}

func TestMoveMakesLinksThatPassOutsideFull(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		m := newMoved(t, Models)
		linkTo(t, filepath.Join("..", "..", "models", "loras", "a.bin"), filepath.Join(m.from, "mine", "outside"))
		m.links = append(m.links, filepath.Join("mine", "outside"))
		s := m.opened(t)
		defer s.Close()
		check(t, s.MoveLocation(ctx, Models, m.to, MoveOptions{Own: true}))
		holds(t, filepath.Join(m.to, "mine", "outside"), "a")
		m.arrived(t, m.to, m.from)
		if text, _ := os.Readlink(filepath.Join(m.to, "mine", "relative")); text != filepath.Join("..", "loras", "a.bin") {
			t.Errorf("link = %s", text)
		}
	})
}

func TestMoveSeesFilesThatComeLast(t *testing.T) {
	defer func(f func(string, ...string) error) { osfs.Before = f }(osfs.Before)
	m := newMoved(t, Models)
	s := m.opened(t)
	defer s.Close()
	late := filepath.Join(m.from, "late.bin")
	osfs.Before = func(change string, paths ...string) error {
		if change == "replace" && filepath.Base(paths[0]) == "verified.json" {
			if left := tree(t, m.from); len(left) == 0 { // Looked at before, and found empty.
				put(t, late, "late")
			}
		}
		return nil
	}
	check(t, s.MoveLocation(ctx, Models, m.to, MoveOptions{Own: true}))
	holds(t, late, "late")
	if all, _ := s.Locations(); len(all[Models]) != 2 {
		t.Error("the old folder is not read any more")
	}
}

// Only of an imported bundle is it known what was in it.
func TestAnUncheckedModelOnAPlaceThatIsAway(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	disk := filepath.Join(w.home, "disk")
	check(t, os.MkdirAll(filepath.Join(disk, "sub"), 0o755))
	check(t, os.WriteFile(filepath.Join(disk, "sub", "m.bin"), weights, 0o644))
	check(t, s.SetLocation(ctx, Models, disk, false, nil))
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "models"), true, nil))
	check(t, os.Rename(disk, disk+"-away"))
	if got := states(t, s); got[1] != Offline {
		t.Errorf("state = %v", got[1])
	}
	key(t, s.Install(ctx, "all", InstallOptions{}), "location.offline")
	check(t, os.Rename(disk+"-away", disk))
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "models"), false, nil))

	// Another tool's import, beside a model that nobody checked. Chosen as an ordinary
	// folder later, anything may be in it.
	other := random(3, 1000)
	w.lock.Components = append(w.lock.Components, lock.Component{ID: "other", Version: "1", Platform: lock.Any, Kind: lock.Model, License: "x", Path: "o.bin",
		Files: []lock.File{pin("o.bin", other)}, Sources: []lock.Source{{Type: "huggingface", Repo: "o/r", Revision: strings.Repeat("c", 40), File: "o.bin"}}})
	third := random(4, 1000)
	w.lock.Components = append(w.lock.Components, lock.Component{ID: "third", Version: "1", Platform: lock.Any, Kind: lock.Model, License: "x", Path: "t.bin",
		Files: []lock.File{pin("t.bin", third)}, Sources: []lock.Source{{Type: "huggingface", Repo: "o/r", Revision: strings.Repeat("d", 40), File: "t.bin"}}})
	w.lock.Features = append(w.lock.Features, lock.Feature{ID: "more", Components: []string{"other", "third"}})
	list := w.bundle("m.bin")
	folder := filepath.Join(filepath.Dir(list), "models")
	check(t, os.WriteFile(filepath.Join(folder, "o.bin"), other, 0o644))
	check(t, s.ImportBundle(ctx, list, ImportOptions{Reference: true}))
	two := w.open("two")
	of := func() []State {
		found, err := two.Status("more")
		check(t, err)
		return []State{found[0].State, found[1].State}
	}
	check(t, os.Rename(folder, folder+"-away"))
	if got := of(); !slices.Equal(got, []State{Offline, Missing}) {
		t.Errorf("states = %v", got)
	}
	check(t, os.Rename(folder+"-away", folder))
	check(t, s.SetLocation(ctx, Models, folder, true, nil))
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "models"), true, nil))
	check(t, os.Rename(folder, folder+"-away"))
	if got := of(); !slices.Equal(got, []State{Offline, Offline}) {
		t.Errorf("states = %v", got)
	}
}
