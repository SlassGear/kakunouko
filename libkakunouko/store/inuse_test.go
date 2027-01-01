package store

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

func breakPack(t *testing.T, pack string) (file string) {
	t.Helper()
	file = filepath.Join(pack, "lib", "data.txt")
	check(t, os.WriteFile(file, []byte("atad"), 0o644))
	return file
}

func TestRepairLeavesAPackThatAnotherToolUses(t *testing.T) {
	old := useWait
	useWait = 500 * time.Millisecond
	defer func() { useWait = old }()
	w := newWorld(t)
	one, two := w.open("one"), w.open("two")
	w.install(one, InstallOptions{})
	pack, _ := w.ready(one)
	file := breakPack(t, pack)
	served := w.served.Load()

	short, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	key(t, one.Install(short, "all", InstallOptions{Repair: true}), "store.inUse")
	if got, _ := os.ReadFile(file); string(got) != "atad" {
		t.Error("the pack was replaced below a tool that uses it")
	}
	if w.served.Load() != served {
		t.Error("it was downloaded before anybody asked whether it can be replaced")
	}
	if got := states(t, one); got != [2]State{Ready, Ready} {
		t.Errorf("states = %v", got)
	}
	// Models and missing packs need nobody to leave.
	check(t, os.RemoveAll(pack))
	w.install(one, InstallOptions{})

	pack, _ = w.ready(one)
	breakPack(t, pack)
	two.Close()
	w.install(one, InstallOptions{Repair: true}) // Its own share is not in the way.
	// It holds its share again, so nobody can take the files away.
	three := w.open("three")
	breakPack(t, pack)
	key(t, three.Install(ctx, "all", InstallOptions{Repair: true}), "store.inUse")
}

// Each of two tools that replace something has to wait for the other, which goes on using its packs.
func TestTwoToolsReplacingAtOnceSpareEachOther(t *testing.T) {
	old := useWait
	useWait = 500 * time.Millisecond
	defer func() { useWait = old }()
	w := newWorld(t)
	one, two := w.open("one"), w.open("two")
	w.install(one, InstallOptions{})
	pack, _ := w.ready(one)
	file := breakPack(t, pack)
	waiting, done := make(chan struct{}), make(chan error, 1)
	go func() {
		first := true
		done <- two.alone(ctx, 3*time.Second, func(fetch.Progress) {
			if first {
				first = false
				close(waiting)
			}
		}, func(context.Context) error { return nil })
	}()
	<-waiting
	key(t, one.Install(ctx, "all", InstallOptions{Repair: true}), "store.inUse")
	if got, _ := os.ReadFile(file); string(got) != "atad" {
		t.Error("the pack was replaced below a tool that only waited for its turn")
	}
	key(t, <-done, "store.inUse")
	two.Close()
	w.install(one, InstallOptions{Repair: true})
}

func TestLeftoversOfAKilledRepair(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, _ := w.ready(s)
	working := filepath.Join(filepath.Dir(pack), ".staging-"+filepath.Base(pack))
	aside := filepath.Join(working, "old")
	meter := fetch.NewMeter(nil, fetch.Progress{})

	// Killed after the new one was in place.
	check(t, os.MkdirAll(filepath.Join(working, "pack", "half"), 0o755))
	check(t, copyTree(ctx, pack, aside, meter))
	put(t, filepath.Join(aside, "output", "song"), "mine")
	w.install(s, InstallOptions{})
	holds(t, filepath.Join(pack, "output", "song"), "mine")
	if exists(working) {
		t.Errorf("the old copy stays for ever: %v", tree(t, working))
	}

	// Killed between the two steps. The old copy went aside because it is damaged, even
	// where only hashing shows it, so it must not come back as a ready one.
	file := breakPack(t, pack)
	check(t, os.MkdirAll(working, 0o755))
	check(t, os.Rename(pack, aside))
	if got := states(t, s); got[0] != Missing {
		t.Errorf("state = %v", got[0])
	}
	w.install(s, InstallOptions{}) // Compares the content.
	holds(t, file, "data")
	holds(t, filepath.Join(pack, "output", "song"), "mine")
	holds(t, filepath.Join(pack+"-kept", "lib", "data.txt"), "atad") // Somebody may have changed it.
	if exists(working) {
		t.Errorf("the working folder stays: %v", tree(t, working))
	}
}

// Status answers and another feature goes on downloading while a pack is replaced.
func TestReplacingBesideADownloadOfTheSameTool(t *testing.T) {
	w := newWorld(t)
	w.lock.Features = []lock.Feature{{ID: "all", Components: []string{"pack", "model"}}, {ID: "pack", Components: []string{"pack"}}, {ID: "model", Components: []string{"model"}}}
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, model := w.ready(s)
	breakPack(t, pack)
	check(t, os.Remove(model))
	w.delay.Store(int64(time.Second))
	started, done := make(chan struct{}), make(chan error, 1)
	go func() {
		first := true
		done <- s.Install(ctx, "model", InstallOptions{Progress: func(fetch.Progress) {
			if first {
				first = false
				close(started)
			}
		}})
	}()
	<-started
	short, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	check(t, s.Install(short, "pack", InstallOptions{Repair: true}))
	check(t, <-done)
	w.ready(s)
}

func TestAFileInPlaceOfOursIsNotRemovedUnasked(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	_, model := w.ready(s)

	// Damaged where nobody wrote: size and time are ours.
	info, err := os.Stat(model)
	check(t, err)
	changed := bytes.Clone(weights)
	changed[0]++
	check(t, os.WriteFile(model, changed, 0o644))
	check(t, os.Chtimes(model, info.ModTime(), info.ModTime()))
	w.install(s, InstallOptions{Repair: true})

	for _, theirs := range [][]byte{changed, []byte("mine")} {
		check(t, os.WriteFile(model, theirs, 0o644))
		check(t, os.Chtimes(model, time.Now(), time.Now().Add(time.Hour)))
		err := s.Install(ctx, "all", InstallOptions{Repair: true})
		key(t, err, "file.wrong")
		if got, _ := os.ReadFile(model); !bytes.Equal(got, theirs) {
			t.Fatal("a file that somebody put in place of ours is gone")
		}
		w.install(s, InstallOptions{Repair: true, Replace: true})
	}
}

// The next version of an app pins other content at the same place.
func TestRepairReplacesOurOlderFile(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	newer := bytes.Clone(weights)
	newer[0]++
	w.files["m.bin"] = newer
	w.lock.Components[1].Files = []lock.File{pin("m.bin", newer)}
	n := w.open("two")
	key(t, n.Install(ctx, "all", InstallOptions{}), "file.wrong")
	check(t, n.Install(ctx, "all", InstallOptions{Repair: true}))
	if got := states(t, n); got != [2]State{Ready, Ready} {
		t.Errorf("states = %v", got)
	}
}

func TestCleanSparesWhatACurrentListNeeds(t *testing.T) {
	w := newWorld(t)
	list := func(name, app string) string {
		l := *w.lock
		l.App = app
		data, err := json.Marshal(map[string]any{"schema": lock.Schema, "schema_version": 1, "app": app, "components": l.Components, "features": l.Features})
		check(t, err)
		path := filepath.Join(w.home, name)
		check(t, os.WriteFile(path, data, 0o644))
		return path
	}
	// A tool whose registered version needs other files; its new list is in place already.
	older := *w.lock
	older.App = "tool"
	older.Components = []lock.Component{w.lock.Components[1]}
	older.Components[0].Files = []lock.File{pin("old.bin", []byte("old"))}
	older.Features = []lock.Feature{{ID: "all", Components: []string{"model"}}}
	place := filepath.Join(w.home, "tool.json")
	o, err := Open(ctx, Options{Root: filepath.Join(w.home, "root"), Models: w.home, Lock: &older, LockPath: place, Version: "1.0.0", Fetcher: w.fetcher})
	check(t, err)
	o.Close()

	visitor := *w.lock
	visitor.App = "launcher"
	s, err := Open(ctx, Options{Root: filepath.Join(w.home, "root"), Models: filepath.Join(w.home, "models"), Lock: &visitor, Fetcher: w.fetcher})
	check(t, err)
	defer s.Close()
	check(t, s.SetMirrors(ctx, Mirrors{Models: w.server.URL, Packs: w.server.URL}))
	w.install(s, InstallOptions{})
	pack, _ := w.ready(s)

	elsewhere := list("elsewhere.json", "tool")
	_, err = s.Clean(ctx, []string{pack}, nil, elsewhere) // Named by the caller.
	key(t, err, "clean.needed")
	all, err := s.Usage(elsewhere)
	check(t, err)
	if len(all) != 2 || all[0].Removable || !slices.Equal(all[0].Apps, []string{"tool"}) {
		t.Errorf("usage = %+v", all)
	}
	if _, err := s.Clean(ctx, []string{pack}, nil, filepath.Join(w.home, "none.json")); err == nil {
		t.Error("a list that cannot be read was ignored")
	}
	list("tool.json", "tool") // Named by the tool.
	_, err = s.Clean(ctx, []string{pack}, nil)
	key(t, err, "clean.needed")
	check(t, os.Remove(place))
	_, err = s.Clean(ctx, []string{pack}, nil)
	check(t, err)
}

func TestAProgramInTheRootOfADisk(t *testing.T) {
	base := filepath.Join(t.TempDir(), "media")
	old := diskBases
	diskBases = []string{base}
	defer func() { diskBases = old }()
	check(t, os.MkdirAll(filepath.Join(base, "empty"), 0o755))
	check(t, os.MkdirAll(filepath.Join(base, "there", "Other"), 0o755))
	for path, want := range map[string]bool{
		"away/tool": false, "away/Tool/tool": false, "empty/tool": false, "empty/Tool/tool": false,
		"there/tool": true, "there/Tool/tool": true,
	} {
		if gone(filepath.Join(base, filepath.FromSlash(path))) != want {
			t.Errorf("%s: gone = %v", path, !want)
		}
	}
}
