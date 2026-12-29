package store

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

func TestAChosenFileThatIsGone(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	disk := filepath.Join(w.home, "disk")
	chosen := filepath.Join(disk, "files", "x.bin")
	put(t, filepath.Join(disk, "files", "other.bin"), "other")
	check(t, os.WriteFile(chosen, weights, 0o644))
	check(t, s.ChooseFile(ctx, "model", chosen))
	w.install(s, InstallOptions{})
	list, err := s.Status("all")
	check(t, err)
	if !list[1].Chosen || list[0].Chosen {
		t.Errorf("status = %+v", list)
	}

	// Its disk is away.
	check(t, os.Rename(disk, disk+"-away"))
	if got := states(t, s); got[1] != Offline {
		t.Errorf("state = %v", got[1])
	}
	key(t, s.Install(ctx, "all", InstallOptions{}), "location.offline")
	check(t, os.Rename(disk+"-away", disk))
	w.ready(s)

	// It is back, but the file was deleted.
	check(t, os.Remove(chosen))
	if got := states(t, s); got[1] != Missing {
		t.Errorf("state = %v", got[1])
	}
	w.install(s, InstallOptions{})
	list, _ = s.Status("all")
	if !list[1].Chosen {
		t.Error("the choice cannot be seen, so nobody can take it back")
	}
	check(t, s.ChooseFile(ctx, "model", ""))
	if list, _ = s.Status("all"); list[1].Chosen {
		t.Error("the choice stays")
	}
}

func TestAChosenFileOnAnUnmountedDisk(t *testing.T) {
	w := newWorld(t)
	old := diskBases
	diskBases = []string{filepath.Join(w.home, "media")}
	defer func() { diskBases = old }()
	s := w.open("one")
	mount := filepath.Join(w.home, "media", "usb")
	check(t, os.MkdirAll(mount, 0o755))
	check(t, os.WriteFile(filepath.Join(mount, "x.bin"), weights, 0o644))
	check(t, s.ChooseFile(ctx, "model", filepath.Join(mount, "x.bin")))
	check(t, os.Remove(filepath.Join(mount, "x.bin"))) // The empty mount point is left.
	if got := states(t, s); got[1] != Offline {
		t.Errorf("state = %v", got[1])
	}
}

func TestABundleThatIsGoneAffectsOnlyItsModels(t *testing.T) {
	w := newWorld(t)
	other := random(3, 1000)
	w.files["o.bin"] = other
	w.lock.Components = append(w.lock.Components, lock.Component{ID: "other", Version: "1", Platform: lock.Any, Kind: lock.Model, License: "x", Path: "sub/o.bin",
		Files: []lock.File{pin("o.bin", other)}, Sources: []lock.Source{{Type: "huggingface", Repo: "o/r", Revision: strings.Repeat("c", 40), File: "o.bin"}}})
	w.lock.Features = append(w.lock.Features, lock.Feature{ID: "other", Components: []string{"pack", "other"}})
	s := w.open("one")
	list := w.bundle("m.bin")
	check(t, s.ImportBundle(ctx, list, ImportOptions{Reference: true}))
	check(t, os.RemoveAll(filepath.Dir(list)))

	two := w.open("two")
	if err := two.Install(ctx, "other", InstallOptions{}); err != nil {
		t.Errorf("something else cannot be installed: %v", err)
	}
	err := s.Install(ctx, "all", InstallOptions{})
	key(t, err, "location.offline")
	if err != nil && !strings.Contains(err.Error(), filepath.Dir(list)) {
		t.Errorf("another folder is blamed: %v", err)
	}
	found, err := s.Checkup(ctx, "other")
	check(t, err)
	for _, f := range found {
		if f.Key == "location.offline" && f.Level != Warning {
			t.Errorf("finding = %+v", f)
		}
	}
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "models"), false, nil)) // Without it.
	w.install(s, InstallOptions{})
}

func TestRepairOfAnAdoptedPack(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	old := filepath.Join(w.home, "old install")
	for name, data := range entries {
		put(t, filepath.Join(old, filepath.FromSlash(name)), string(data))
	}
	if exists("/proc") {
		linkTo(t, "tool", filepath.Join(old, "bin", "alias"))
	}
	put(t, filepath.Join(old, "installed.json"), `{"id":"old"}`)
	put(t, filepath.Join(old, "theirs"), "theirs")
	adopt := func() {
		if ok, err := s.Adopt(ctx, "pack", old); !ok || err != nil {
			t.Fatalf("adopted: %v, %v", ok, err)
		}
	}
	adopt()
	w.install(s, InstallOptions{Repair: true})
	if pack, _ := w.ready(s); pack != old {
		t.Errorf("a good one was replaced by %s", pack)
	}
	served := w.served.Load()
	w.install(s, InstallOptions{Repair: true})
	if w.served.Load() != served {
		t.Error("it is known by now what belongs in it")
	}

	file := breakPack(t, old)
	before := snap(t, old)
	w.install(s, InstallOptions{Repair: true})
	pack, _ := w.ready(s)
	if inside(old, pack) {
		t.Errorf("pack = %s", pack)
	}
	for path, e := range snap(t, old) {
		if before[path].data != e.data || !before[path].info.ModTime().Equal(e.info.ModTime()) {
			t.Errorf("%s was changed", path)
		}
	}
	holds(t, file, "atad")
	// The tool offers its old folder at every start.
	adopt()
	if now, _ := w.ready(s); now != pack {
		t.Errorf("pack = %s", now)
	}
	served = w.served.Load()
	w.install(s, InstallOptions{Repair: true})
	if w.served.Load() != served {
		t.Error("it was downloaded again")
	}
}

func TestBundleAtAnUnknownPath(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	_, err := s.InspectBundle(filepath.Join(w.home, "none"))
	key(t, err, "bundle.notFound")
	key(t, s.ImportBundle(ctx, filepath.Join(w.home, "none", "list.json"), ImportOptions{}), "bundle.notFound")
}

func TestAModelFolderThatIsOnlyRead(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	folder := filepath.Join(w.home, "library")
	check(t, os.MkdirAll(filepath.Join(folder, "sub"), 0o755))
	check(t, os.WriteFile(filepath.Join(folder, "sub", "m.bin"), weights, 0o644))
	check(t, os.Chmod(folder, 0o555))
	defer os.Chmod(folder, 0o755)
	check(t, s.ReadLocation(ctx, Models, folder, nil))
	check(t, s.ReadLocation(ctx, Models, folder, nil))
	w.install(s, InstallOptions{})
	if _, model := w.ready(s); !inside(folder, model) {
		t.Errorf("model = %s", model)
	}
	all, err := s.Locations()
	check(t, err)
	if len(all[Models]) != 2 || all[Models][0].Path != filepath.Join(w.home, "models") || all[Models][1].Path != folder {
		t.Errorf("locations = %+v", all[Models])
	}
	key(t, s.ReadLocation(ctx, Models, filepath.Join(w.home, "none"), nil), "location.offline")
	if err := s.ReadLocation(ctx, Components, folder, nil); err == nil {
		t.Error("packs are not looked for in folders of others")
	}
}

func TestAnAppKeepsItsPath(t *testing.T) {
	w := newWorld(t)
	root := filepath.Join(w.home, "root")
	app := put(t, filepath.Join(w.home, "app", "tool"), "x")
	path := func(given string) (out string) {
		s, err := Open(ctx, Options{Root: root, Models: w.home, Lock: w.lock, LockPath: "/x", Version: "1.0.0", Path: given, Fetcher: w.fetcher})
		check(t, err)
		s.Close()
		data, err := os.ReadFile(filepath.Join(root, "apps", "one.json"))
		check(t, err)
		var fields struct{ Path string }
		check(t, json.NewDecoder(bytes.NewReader(data)).Decode(&fields))
		return fields.Path
	}
	for _, step := range []struct{ given, want string }{{"", ""}, {app, app}, {"", app}, {app + "2", app + "2"}, {app, app}} {
		if got := path(step.given); got != step.want {
			t.Errorf("after %q: %q", step.given, got)
		}
	}
	check(t, os.Remove(app))
	if got := path(""); got != "" {
		t.Errorf("an uninstalled app is still at %s", got)
	}
}
