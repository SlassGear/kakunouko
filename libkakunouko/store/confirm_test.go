package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
)

func TestMoveComparesUnfinishedWorkBeforeItGoes(t *testing.T) {
	const good = "the only good copy"
	eachMove(t, func(t *testing.T) {
		for name, x := range map[string]struct {
			make func(path string)
			gone bool
		}{
			"absent":    {func(string) {}, false},
			"empty":     {func(path string) { put(t, path, "") }, false},
			"truncated": {func(path string) { put(t, path, good[:5]) }, false},
			"different": {func(path string) { put(t, path, strings.ToUpper(good)) }, false},
			"directory": {func(path string) { put(t, filepath.Join(path, "y"), good) }, false},
			"good":      {func(path string) { put(t, path, good) }, true},
			"longer":    {func(path string) { put(t, path, good+" and more") }, true},
		} {
			for _, where := range []string{"source", "target"} {
				t.Run(name+" in the "+where, func(t *testing.T) {
					w := newWorld(t)
					s := w.open("one")
					w.install(s, InstallOptions{})
					from, to := filepath.Join(w.home, "models"), filepath.Join(w.home, "to")
					work := put(t, filepath.Join(from, "l", ".moving-x.bin"), good)
					x.make(filepath.Join(map[string]string{"source": from, "target": to}[where], "l", "x.bin"))
					check(t, s.MoveLocation(ctx, Models, to, MoveOptions{Own: true}))
					w.ready(s)
					if x.gone {
						if exists(from) {
							t.Errorf("left: %v", tree(t, from))
						}
						return
					}
					holds(t, work, good)
					if all, _ := s.Locations(); len(all[Models]) != 2 {
						t.Error("its folder is not read any more")
					}
				})
			}
		}
	})
}

// The same for packs, and for what lies in the new folder.
func TestMoveSparesOtherContentUnderWorkingNames(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		pack, model := w.ready(s)
		from, name := filepath.Dir(pack), filepath.Base(pack)
		meter := fetch.NewMeter(nil, fetch.Progress{})
		work := filepath.Join(from, ".moving-"+name)
		check(t, copyTree(ctx, pack, work, meter))
		breakPack(t, pack) // The good one is under the working name.
		to := filepath.Join(w.home, "to")
		there := filepath.Join(to, ".moving-"+name)
		check(t, os.MkdirAll(to, 0o755))
		check(t, copyTree(ctx, work, there, meter))
		check(t, s.MoveLocation(ctx, Components, to, MoveOptions{}))
		holds(t, filepath.Join(work, "lib", "data.txt"), "data")
		holds(t, filepath.Join(there, "lib", "data.txt"), "data")
		holds(t, filepath.Join(to, name, "lib", "data.txt"), "atad")

		// Half a copy of the pack, up to the middle of a file, is nobody's.
		half := filepath.Join(to, ".moving-old-"+name)
		put(t, filepath.Join(half, "bin", "tool"), string(program[:1000]))
		check(t, s.MoveLocation(ctx, Components, filepath.Join(w.home, "last"), MoveOptions{}))
		if exists(half) {
			t.Error("half a copy stays")
		}

		models := filepath.Join(w.home, "new models")
		other := put(t, filepath.Join(models, "sub", ".moving-m.bin"), "something else")
		check(t, s.MoveLocation(ctx, Models, models, MoveOptions{}))
		holds(t, other, "something else")
		if now, err := s.Path("model"); err != nil || now == model {
			t.Errorf("the model is at %s, %v", now, err)
		}
	})
}

func TestComparingUnfinishedWorkCanBeCancelled(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	_, model := w.ready(s)
	work := put(t, filepath.Join(filepath.Dir(model), ".moving-m.bin"), string(weights))
	short, cancel := context.WithCancel(ctx)
	defer cancel()
	progress := func(p fetch.Progress) {
		if p.Stage == "verify" && p.File == ".moving-m.bin" {
			cancel()
		}
	}
	if err := s.MoveLocation(short, Models, filepath.Join(w.home, "to"), MoveOptions{Progress: progress}); !errors.Is(err, context.Canceled) {
		t.Errorf("got %v", err)
	}
	holds(t, work, string(weights))
	if _, now := w.ready(s); now != model {
		t.Errorf("model = %s", now)
	}
}

func TestAnAwayDiskNeverLeadsToADownload(t *testing.T) {
	for _, used := range []bool{true, false} {
		for _, stray := range []string{"", ".Trash-1000", "lost+found", "desktop.ini", "Thumbs.db", "System Volume Information", "$RECYCLE.BIN"} {
			w := newWorld(t)
			s := w.open("one")
			folder := filepath.Join(w.home, "library")
			check(t, os.MkdirAll(filepath.Join(folder, "sub"), 0o755))
			check(t, os.WriteFile(filepath.Join(folder, "sub", "m.bin"), weights, 0o644))
			// As v0.1.0 leaves a folder that cannot be written.
			check(t, s.change(ctx, func(v *settings) error {
				v.places[Models] = []place{{Path: filepath.Join(w.home, "models")}, {Path: folder}}
				return nil
			}))
			check(t, os.MkdirAll(filepath.Join(w.home, "models"), 0o755))
			s.Close()
			s = w.open("one")
			if used {
				w.install(s, InstallOptions{})
			} else if got := states(t, s); got[1] != Unverified {
				t.Fatalf("state = %v", got[1])
			}
			check(t, os.Rename(folder, folder+"-away"))
			check(t, os.Mkdir(folder, 0o755))
			if stray != "" {
				check(t, os.Mkdir(filepath.Join(folder, stray), 0o755))
			}
			if got := states(t, s); got[1] != Offline {
				t.Errorf("used %v, %q: state = %v", used, stray, got[1])
			}
			key(t, s.Install(ctx, "all", InstallOptions{}), "location.offline")
			key(t, s.SetLocation(ctx, Models, folder, true, nil), "location.offline")
			key(t, s.MoveLocation(ctx, Models, folder, MoveOptions{}), "location.offline")
			if all, _ := s.Locations(); all[Models][1].Connected {
				t.Error("it is shown as connected")
			}
		}
	}
}

func TestAReadOnlyFolderThatWasAlwaysEmpty(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	folder := filepath.Join(w.home, "library")
	check(t, os.MkdirAll(folder, 0o755))
	check(t, s.change(ctx, func(v *settings) error {
		v.places[Models] = append(v.places[Models], place{Path: folder})
		v.places[Models][0].untouched = false
		return nil
	}))
	check(t, os.MkdirAll(filepath.Join(w.home, "models"), 0o755))
	if got := states(t, s); got[1] != Missing {
		t.Errorf("state = %v", got[1])
	}
	w.install(s, InstallOptions{})
}

func TestAnAwayPlaceChosenThroughALink(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	disk, alias := filepath.Join(w.home, "disk"), filepath.Join(w.home, "alias")
	check(t, s.SetLocation(ctx, Models, disk, false, nil))
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "models"), true, nil))
	check(t, os.RemoveAll(disk))
	check(t, os.Mkdir(disk, 0o755))
	linkTo(t, disk, alias)
	for _, to := range []string{alias, filepath.Join(alias, "below")} {
		key(t, s.SetLocation(ctx, Models, to, true, nil), "location.offline")
		key(t, s.MoveLocation(ctx, Models, to, MoveOptions{}), "location.offline")
	}
	if left, _ := os.ReadDir(disk); len(left) > 0 {
		t.Errorf("written to the wrong disk: %v", left)
	}
}

func TestABundleThatWasExtractedAgain(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	list := w.bundle("p.part01", "p.part02", "m.bin")
	check(t, s.ImportBundle(ctx, list, ImportOptions{Reference: true}))
	w.ready(s)
	check(t, os.RemoveAll(filepath.Dir(list)))
	w.bundle("p.part01", "p.part02", "m.bin")
	if got := states(t, s); got[1] != Offline {
		t.Errorf("state = %v", got[1])
	}
	check(t, s.ImportBundle(ctx, list, ImportOptions{Reference: true}))
	if _, model := w.ready(s); !inside(filepath.Dir(list), model) {
		t.Errorf("model = %s", model)
	}
	if all, _ := s.Locations(); len(all[Models]) != 2 || !all[Models][1].Connected {
		t.Errorf("locations = %+v", all[Models])
	}
}
