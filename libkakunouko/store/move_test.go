package store

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
)

func put(t *testing.T, file, text string) string {
	t.Helper()
	check(t, os.MkdirAll(filepath.Dir(file), 0o755))
	check(t, os.WriteFile(file, []byte(text), 0o644))
	return file
}

func linkTo(t *testing.T, to, at string) {
	t.Helper()
	check(t, os.MkdirAll(filepath.Dir(at), 0o755))
	if err := os.Symlink(to, at); err != nil && runtime.GOOS == "windows" {
		t.Skip("links need a privilege on Windows: ", err)
	} else {
		check(t, err)
	}
}

func holds(t *testing.T, file, text string) {
	t.Helper()
	if got, err := os.ReadFile(file); err != nil || string(got) != text {
		t.Errorf("%s = %q, %v", file, got, err)
	}
}

// ComfyUI folders often share models through links.
func TestMoveIntoAFolderThatLeadsBack(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		for name, prepare := range map[string]func(t *testing.T, from, to string){
			"folder link": func(t *testing.T, from, to string) { linkTo(t, filepath.Join(from, "sub"), filepath.Join(to, "sub")) },
			"file link": func(t *testing.T, from, to string) {
				linkTo(t, filepath.Join(from, "sub", "m.bin"), filepath.Join(to, "sub", "m.bin"))
			},
			"to another one": func(t *testing.T, from, to string) {
				linkTo(t, filepath.Join(from, "copy.bin"), filepath.Join(to, "sub", "m.bin"))
			},
			"empty folder": func(t *testing.T, from, to string) { linkTo(t, filepath.Join(from, "loras"), filepath.Join(to, "sub")) },
		} {
			t.Run(name, func(t *testing.T) {
				w := newWorld(t)
				s := w.open("one")
				w.install(s, InstallOptions{})
				_, model := w.ready(s)
				from, to := filepath.Join(w.home, "models"), filepath.Join(w.home, "comfy")
				check(t, os.WriteFile(filepath.Join(from, "copy.bin"), weights, 0o644))
				put(t, filepath.Join(from, "loras", "l.bin"), "lora")
				prepare(t, from, to)
				err := s.MoveLocation(ctx, Models, to, MoveOptions{Own: true})
				key(t, err, "move.linked")
				w.ready(s)
				if got, _ := os.ReadFile(model); !bytes.Equal(got, weights) {
					t.Fatal("the model is gone")
				}
				holds(t, filepath.Join(from, "loras", "l.bin"), "lora")
				if all, _ := s.Locations(); len(all[Models]) != 1 || all[Models][0].Path != from {
					t.Errorf("locations = %+v", all[Models])
				}
			})
		}
	})
}

func TestMoveNestedThroughLinks(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		from := filepath.Join(w.home, "models")
		linkTo(t, from, filepath.Join(w.home, "alias"))
		linkTo(t, filepath.Join(from, "sub"), filepath.Join(w.home, "deep"))
		linkTo(t, w.home, filepath.Join(w.home, "above"))
		for _, to := range []string{"alias/new", "deep", "deep/new/er", "above/models/x", "above"} {
			key(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, filepath.FromSlash(to)), MoveOptions{Own: true}), "location.nested")
			w.ready(s)
		}
		check(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "alias"), MoveOptions{Own: true})) // The same folder.
		w.ready(s)
		if got := tree(t, from); len(got) != 1 {
			t.Errorf("files = %v", got)
		}
	})
}

func TestMoveHardLinks(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		from, to := filepath.Join(w.home, "models"), filepath.Join(w.home, "comfy")
		check(t, os.MkdirAll(filepath.Join(to, "sub"), 0o755))
		if err := os.Link(filepath.Join(from, "sub", "m.bin"), filepath.Join(to, "sub", "m.bin")); err != nil {
			t.Skip(err)
		}
		put(t, filepath.Join(from, "a.bin"), "twice")
		check(t, os.Link(filepath.Join(from, "a.bin"), filepath.Join(from, "b.bin")))
		if err := s.MoveLocation(ctx, Models, to, MoveOptions{Own: true}); err != nil && fault.Key(err) == "" {
			t.Fatal(err)
		}
		w.ready(s)
		for _, folder := range []string{from, to} { // One file under two names costs nothing, so both stay.
			if got, _ := os.ReadFile(filepath.Join(folder, "sub", "m.bin")); !bytes.Equal(got, weights) {
				t.Errorf("nothing left in %s", folder)
			}
		}
		holds(t, filepath.Join(to, "a.bin"), "twice")
		holds(t, filepath.Join(to, "b.bin"), "twice")
	})
}

// During the copy and at every step, one of the disks is gone and comes back later.
func TestMoveWithADiskPulled(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a folder with open files cannot be renamed")
	}
	defer func(f func(string, ...string) error, d func(string, string) bool) { osfs.Before, sameDisk = f, d }(osfs.Before, sameDisk)
	sameDisk = func(string, string) bool { return false }
	for _, kind := range []string{Models, Components} {
		m := newMoved(t, kind)
		start := snap(t, m.home)
		for _, pulled := range []string{m.from, m.to} {
			for n := 1; ; n++ {
				start.restore(t, m.home)
				s, i := m.opened(t), 0
				osfs.Before = func(string, ...string) error {
					if i++; i >= n && !exists(m.home+"/away") && exists(filepath.Join(pulled, markerName)) {
						check(t, os.Rename(pulled, m.home+"/away"))
						check(t, os.Mkdir(pulled, 0o755)) // Its mount point.
					}
					return nil
				}
				err := s.MoveLocation(ctx, kind, m.to, MoveOptions{Own: true})
				osfs.Before = func(string, ...string) error { return nil }
				s.Close()
				if exists(m.home + "/away") {
					check(t, os.RemoveAll(pulled))
					check(t, os.Rename(m.home+"/away", pulled))
				}
				t.Run(fmt.Sprintf("%s %s %d", kind, filepath.Base(pulled), n), func(t *testing.T) {
					if m.found(t); t.Failed() {
						t.Errorf("the move ended with %v", err)
					}
				})
				if i < n {
					break
				}
			}
		}
	}
}

func TestTwoProgramsMoveAtOnce(t *testing.T) {
	for _, targets := range [][2]string{{"one", "one"}, {"one", "two"}} {
		for _, near := range []string{"", "1"} {
			m := newMoved(t, Models)
			var all []*exec.Cmd
			for _, name := range targets {
				c := m.child("STORE_TEST_KIND=models", "STORE_TEST_NEAR="+near, "STORE_TEST_MOVE="+filepath.Join(m.home, name))
				check(t, c.Start())
				all = append(all, c)
			}
			busy := 0 // One gives up when the other waits for it to end.
			for _, c := range all {
				if err := c.Wait(); err != nil && c.ProcessState.ExitCode() == 8 {
					busy++
				} else {
					check(t, err)
				}
			}
			if busy > 1 {
				t.Error("both gave up")
			}
			at, other := filepath.Join(m.home, targets[0]), filepath.Join(m.home, targets[1])
			if !exists(at) || len(tree(t, at)) == 0 {
				at, other = other, at
			}
			if at == other {
				other = m.from
			}
			m.to = at
			m.found(t)
			m.arrived(t, at, m.from)
			if exists(other) && len(tree(t, other)) > 0 {
				t.Errorf("%s is still there", other)
			}
		}
	}
}

func TestMoveBesideOtherPrograms(t *testing.T) {
	defer func(f func(string, ...string) error) { osfs.Before = f }(osfs.Before)
	eachMove(t, func(t *testing.T) {
		m := newMoved(t, Models)
		s := m.opened(t)
		defer s.Close()
		a, sub := filepath.Join(m.from, "loras", "a.bin"), filepath.Join(m.from, "sub", "m.bin")
		osfs.Before = func(change string, paths ...string) error {
			if change == "replace" && filepath.Base(paths[0]) == "settings.json" && !exists(filepath.Join(m.from, "new.bin")) {
				put(t, a, "newer")
				put(t, filepath.Join(m.from, "new.bin"), "added")
				put(t, filepath.Join(m.from, "loras", "new.bin"), "added")
				put(t, filepath.Join(m.to, "loras", "new.bin"), "other")
				if near := sameDisk(m.from, m.to); near {
					put(t, filepath.Join(m.to, "sub", "m.bin"), "theirs")
				}
			}
			return nil
		}
		check(t, s.MoveLocation(ctx, Models, m.to, MoveOptions{Own: true}))
		osfs.Before = func(string, ...string) error { return nil }
		holds(t, a, "newer")
		holds(t, filepath.Join(m.from, "new.bin"), "added")
		holds(t, filepath.Join(m.from, "loras", "new.bin"), "added")
		holds(t, filepath.Join(m.to, "loras", "new.bin"), "other")
		if exists(filepath.Join(m.to, "loras", "a.bin")) {
			t.Error("an older copy is in the way")
		}
		if exists(sub) { // Somebody took its place.
			holds(t, filepath.Join(m.to, "sub", "m.bin"), "theirs")
			holds(t, sub, string(weights))
			check(t, os.Remove(filepath.Join(m.to, "sub", "m.bin")))
		}
		check(t, os.Remove(filepath.Join(m.to, "loras", "new.bin")))
		check(t, s.MoveLocation(ctx, Models, m.to, MoveOptions{Own: true})) // Takes the rest.
		holds(t, filepath.Join(m.to, "loras", "a.bin"), "newer")
		holds(t, filepath.Join(m.to, "loras", "new.bin"), "added")
		m.ready(s)
		if exists(m.from) {
			t.Errorf("left: %v", tree(t, m.from))
		}
	})
}

// What an earlier move left is compared, whatever its size and time say.
func TestMoveDoesNotTrustLeftovers(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		m := newMoved(t, Models)
		a := filepath.Join(m.from, "loras", "a.bin")
		info, err := os.Stat(a)
		check(t, err)
		old := put(t, filepath.Join(m.to, "loras", ".moving-a.bin"), "z")
		check(t, os.Chtimes(old, info.ModTime(), info.ModTime()))
		s := m.opened(t)
		defer s.Close()
		check(t, s.MoveLocation(ctx, Models, m.to, MoveOptions{Own: true}))
		m.found(t)
		holds(t, filepath.Join(m.to, "loras", "a.bin"), "a")
		check(t, s.MoveLocation(ctx, Models, m.from, MoveOptions{Own: true})) // Without the rest.
		m.found(t)
		holds(t, old, "z") // Not from this file, so it is not ours to delete.
		if left := tree(t, m.to); len(left) != 1 {
			t.Errorf("left: %v", left)
		}
	})
}

func TestMovePacksThatAreInBothFolders(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		m := newMoved(t, Components)
		s := m.opened(t)
		pack, _ := m.ready(s)
		name := filepath.Base(pack)
		first := snap(t, m.home)
		copied := func(edit func(there string)) string {
			s.Close() // Its lock is in the folder that is replaced.
			first.restore(t, m.home)
			s = m.opened(t)
			there := filepath.Join(m.to, name)
			check(t, os.MkdirAll(m.to, 0o755))
			check(t, copyTree(ctx, pack, there, fetch.NewMeter(nil, fetch.Progress{})))
			edit(there)
			return there
		}
		move := func() error { return s.MoveLocation(ctx, Components, m.to, MoveOptions{}) }

		there := copied(func(there string) { check(t, os.RemoveAll(filepath.Join(there, "lib", "deep"))) })
		check(t, move()) // Half of one, left when its removal was ended.
		m.ready(s)
		holds(t, filepath.Join(there, "lib", "deep", "er", "x"), "x")

		there = copied(func(there string) { check(t, os.Remove(filepath.Join(there, receiptName))) })
		check(t, move())
		if now, _ := m.ready(s); now != there {
			t.Errorf("pack = %s", now)
		}

		// Damaged, with the size and time of the good one.
		there = copied(func(there string) {
			file := filepath.Join(there, "lib", "data.txt")
			info, err := os.Stat(file)
			check(t, err)
			breakPack(t, there)
			check(t, os.Chtimes(file, info.ModTime(), info.ModTime()))
		})
		key(t, move(), "move.conflict")
		if now, _ := m.ready(s); now != pack {
			t.Errorf("pack = %s", now)
		}

		// A program wrote into it. Both have something of their own.
		copied(func(there string) { put(t, filepath.Join(there, "theirs"), "1") })
		put(t, filepath.Join(pack, "mine"), "2")
		key(t, move(), "move.conflict")
		holds(t, filepath.Join(pack, "mine"), "2")
		// It has all of ours and more.
		check(t, os.Remove(filepath.Join(pack, "mine")))
		check(t, move())
		holds(t, filepath.Join(there, "theirs"), "1")
		m.ready(s)
		if exists(pack) {
			t.Error("the old one is still there")
		}
	})
}

func TestMoveLeavesOtherPlacesAlone(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		models := filepath.Join(w.home, "models")
		more := filepath.Join(models, "bundle", "models")
		check(t, s.SetLocation(ctx, Components, filepath.Join(models, "packs"), false, nil))
		check(t, s.SetLocation(ctx, Models, more, true, nil))
		put(t, filepath.Join(more, "x.bin"), "x")
		check(t, s.SetLocation(ctx, Models, models, true, nil))
		w.install(s, InstallOptions{})
		pack, _ := w.ready(s)
		put(t, filepath.Join(models, "mine.bin"), "mine")
		to := filepath.Join(w.home, "to")
		check(t, s.MoveLocation(ctx, Models, to, MoveOptions{Own: true}))
		if now, _ := w.ready(s); now != pack {
			t.Errorf("the pack went to %s", now)
		}
		holds(t, filepath.Join(to, "mine.bin"), "mine")
		holds(t, filepath.Join(more, "x.bin"), "x")

		// One folder for everything, even that of our own files.
		root := filepath.Join(w.home, "root")
		check(t, s.MoveLocation(ctx, Models, root, MoveOptions{Own: true}))
		check(t, s.MoveLocation(ctx, Components, root, MoveOptions{}))
		w.ready(s)
		check(t, s.MoveLocation(ctx, Models, to, MoveOptions{Own: true}))
		holds(t, filepath.Join(to, "mine.bin"), "mine")
		if left := tree(t, to); len(left) != 2 {
			t.Errorf("moved: %v", left)
		}
		w.ready(s)
		check(t, s.MoveLocation(ctx, Components, to, MoveOptions{}))
		w.ready(s)
	})
}

func TestMoveFromALink(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		m := newMoved(t, Models)
		disk := filepath.Join(m.home, "disk")
		check(t, os.Rename(m.from, disk))
		linkTo(t, disk, m.from)
		s := m.opened(t)
		defer s.Close()
		check(t, s.MoveLocation(ctx, Models, m.to, MoveOptions{Own: true}))
		m.found(t)
		if left := tree(t, disk); len(left) > 0 {
			t.Errorf("left: %v", left)
		}
		if _, err := os.Stat(m.from); err != nil {
			t.Errorf("the link of the user: %v", err)
		}
	})
}

// Without asking, neither the user's files nor what their links need goes away.
func TestMoveKeepsWhatLinksNeed(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		from, to := filepath.Join(w.home, "models"), filepath.Join(w.home, "to")
		outside := put(t, filepath.Join(w.home, "outside", "o.bin"), "o")
		linkTo(t, filepath.Join("..", "sub", "m.bin"), filepath.Join(from, "comfy", "m.bin"))
		linkTo(t, filepath.Dir(outside), filepath.Join(from, "outside"))
		linkTo(t, filepath.Join(w.home, "unplugged"), filepath.Join(from, "gone"))
		check(t, s.MoveLocation(ctx, Models, to, MoveOptions{}))
		w.ready(s)
		if _, err := os.Stat(filepath.Join(from, "comfy", "m.bin")); err != nil {
			t.Error(err)
		}
		check(t, s.MoveLocation(ctx, Models, from, MoveOptions{}))
		check(t, s.MoveLocation(ctx, Models, to, MoveOptions{Own: true}))
		if _, model := w.ready(s); !inside(to, model) {
			t.Errorf("model = %s", model)
		}
		if _, err := os.Stat(filepath.Join(to, "comfy", "m.bin")); err != nil {
			t.Error(err)
		}
		holds(t, filepath.Join(from, "outside", "o.bin"), "o") // Stays, and is still read.
		if text, _ := os.Readlink(filepath.Join(from, "gone")); text != filepath.Join(w.home, "unplugged") {
			t.Error("a link to a disk that is not connected is gone")
		}
	})
}

// A file that somebody changed is not ours, and moving does not make it a verified one.
func TestMoveDoesNotVouchForChangedFiles(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		_, model := w.ready(s)
		changed := bytes.Clone(weights)
		changed[0]++
		check(t, os.WriteFile(model, changed, 0o644))
		check(t, os.Chtimes(model, time.Now(), time.Now().Add(time.Hour)))
		check(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "to"), MoveOptions{}))
		if !exists(model) {
			t.Error("it was taken without asking")
		}
		check(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "last"), MoveOptions{}))
		check(t, s.SetLocation(ctx, Models, filepath.Dir(filepath.Dir(model)), true, nil))
		check(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "to"), MoveOptions{Own: true}))
		if got := states(t, s); got[1] != Unverified {
			t.Errorf("state = %v", got[1])
		}
	})
}
