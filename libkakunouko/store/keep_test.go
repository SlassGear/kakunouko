package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// Nothing that others put into our folders may be lost.

// later opens the store as a version that needs neither the pack nor the model, twice, so
// that the previous version does not need them either.
func (w *world) later() *Store {
	w.t.Helper()
	next := *w.lock
	c := w.lock.Components[1]
	c.Path, c.Files = "sub/m2.bin", []lock.File{pin("m2.bin", []byte("new"))}
	next.Components, next.Features = []lock.Component{c}, []lock.Feature{{ID: "all", Components: []string{"model"}}}
	for _, version := range []string{"2.0.0", "3.0.0"} {
		s, err := Open(ctx, Options{Root: filepath.Join(w.home, "root"), Models: filepath.Join(w.home, "models"), Lock: &next, Version: version, Fetcher: w.fetcher})
		check(w.t, err)
		if version == "3.0.0" {
			w.t.Cleanup(s.Close)
			return s
		}
		s.Close()
	}
	return nil
}

func usageOf(t *testing.T, s *Store, path string) *Usage {
	t.Helper()
	all, err := s.Usage()
	check(t, err)
	if n := slices.IndexFunc(all, func(u Usage) bool { return u.Path == path }); n >= 0 {
		return &all[n]
	}
	return nil
}

func TestReplacingAPackKeepsWhatOthersPutThere(t *testing.T) {
	w := newWorld(t)
	w.files["p.part01"], w.files["p.part02"] = nil, nil
	entries["lib/mod.py"] = []byte("import x")
	defer delete(entries, "lib/mod.py")
	archive := tarball(t, "tar.gz", "")
	w.files["p"] = archive
	w.lock.Components[0].Files = []lock.File{pin("p", archive)}
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, _ := w.ready(s)

	song := put(t, filepath.Join(pack, "output", "deep", "song.mp3"), "mine")
	beside := put(t, filepath.Join(pack, "lib", "deep", "mine.txt"), "beside ours")
	check(t, os.MkdirAll(filepath.Join(pack, "extension", ".git", "refs"), 0o755))
	put(t, filepath.Join(pack, "extension", "main.py"), "extension")
	pyc := put(t, filepath.Join(pack, "lib", "__pycache__", "mod.cpython-312.opt-1.pyc"), "compiled")
	theirs := put(t, filepath.Join(pack, "lib", "__pycache__", "other.cpython-312.pyc"), "compiled")
	outside := filepath.Join(w.home, "outside")
	put(t, filepath.Join(outside, "big"), "elsewhere")
	if runtime.GOOS != "windows" {
		linkTo(t, outside, filepath.Join(pack, "models"))
	}
	whole := func(t *testing.T) {
		t.Helper()
		holds(t, song, "mine")
		holds(t, beside, "beside ours")
		holds(t, theirs, "compiled")
		holds(t, filepath.Join(pack, "extension", "main.py"), "extension")
		if !exists(filepath.Join(pack, "extension", ".git", "refs")) {
			t.Error("a folder of theirs is not as it was")
		}
		if runtime.GOOS != "windows" {
			holds(t, filepath.Join(pack, "models", "big"), "elsewhere")
		}
		if left, _ := filepath.Glob(filepath.Join(filepath.Dir(pack), ".staging-*")); len(left) > 0 {
			t.Errorf("left: %v", left)
		}
	}

	// A plain installation replaces it when a file is missing.
	check(t, os.Remove(filepath.Join(pack, "lib", "data.txt")))
	w.install(s, InstallOptions{})
	whole(t)
	if exists(pyc) || exists(pack+"-kept") {
		t.Error("something of ours was kept")
	}

	// What they changed has no place in the new one. Each time it goes to a folder of its own.
	for _, kept := range []string{"-kept", "-kept-2"} {
		breakPack(t, pack)
		put(t, filepath.Join(pack, "lib", "deep", "er", "x"), "longer")
		w.install(s, InstallOptions{Repair: true})
		whole(t)
		holds(t, filepath.Join(pack+kept, "lib", "data.txt"), "atad")
		holds(t, filepath.Join(pack+kept, "lib", "deep", "er", "x"), "longer")
		if got := tree(t, pack+kept); len(got) != 2 {
			t.Errorf("kept: %v", got)
		}
		if usageOf(t, s, pack+kept) != nil {
			t.Error("it is taken for a pack")
		}
	}

	// Damage that nobody wrote has the old time. That is ours.
	file := breakPack(t, pack)
	check(t, os.Chtimes(file, modified, modified))
	w.install(s, InstallOptions{Repair: true})
	whole(t)
	if exists(pack + "-kept-3") {
		t.Error("our own damaged file was kept")
	}
}

// Wherever it ends, the next run brings everything back.
func TestReplacingAPackEndsAtEveryStep(t *testing.T) {
	defer func(f func(string, ...string) error) { osfs.Before = f }(osfs.Before)
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, _ := w.ready(s)
	song := put(t, filepath.Join(pack, "output", "song.mp3"), "mine")
	beside := put(t, filepath.Join(pack, "lib", "mine.txt"), "beside ours")
	for n, done := 1, false; !done; n++ {
		check(t, os.Remove(filepath.Join(pack, "lib", "data.txt")))
		i := 0
		osfs.Before = func(string, ...string) error {
			if i++; i >= n {
				return errors.New("the disk does not answer")
			}
			return nil
		}
		s.Install(ctx, "all", InstallOptions{})
		done = i < n
		osfs.Before = func(string, ...string) error { return nil }
		w.install(s, InstallOptions{})
		holds(t, song, "mine")
		holds(t, beside, "beside ours")
		if left, _ := os.ReadDir(filepath.Dir(pack)); len(left) > 3 { // The pack, the marker and .downloads.
			t.Fatalf("step %d left %v", n, left)
		}
	}
}

// Security software may refuse both renames. Then the old one is the only copy.
func TestAPackThatCannotComeBackIsKept(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, _ := w.ready(s)
	put(t, filepath.Join(pack, "song"), "mine")
	working := stagingOf(filepath.Dir(pack), w.lock.Components[0])
	check(t, os.MkdirAll(working, 0o755))
	check(t, os.Rename(pack, filepath.Join(working, "old")))
	delete(w.files, "p.part01")
	if err := s.Install(ctx, "all", InstallOptions{}); err == nil {
		t.Fatal("it was installed without a source")
	}
	holds(t, filepath.Join(working, "old", "song"), "mine")
	// A damaged archive ends it while it is unpacked.
	err := (&install{Store: s}).unpack(ctx, w.lock.Components[0], []string{put(t, filepath.Join(w.home, "bad"), "no archive")}, filepath.Dir(pack), "")
	if err == nil {
		t.Fatal("it was unpacked")
	}
	holds(t, filepath.Join(working, "old", "song"), "mine")
}

func TestCleanKeepsWhatOthersPutIntoAPack(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, _ := w.ready(s)
	song := put(t, filepath.Join(pack, "output", "song.mp3"), "mine")
	changed := put(t, filepath.Join(pack, "lib", "data.txt"), "atad")
	check(t, os.MkdirAll(filepath.Join(pack, "empty", "folders"), 0o755))
	// A copy is the user's, whatever is in it.
	other := filepath.Join(filepath.Dir(pack), "my copy")
	check(t, copyTree(ctx, pack, other, fetch.NewMeter(nil, fetch.Progress{})))
	s.Close()
	n := w.later()
	if u := usageOf(t, n, other); u == nil || u.Removable {
		t.Errorf("usage of a copy = %+v", u)
	}
	_, err := n.Clean(ctx, []string{other}, nil)
	key(t, err, "clean.needed")

	if u := usageOf(t, n, pack); u == nil || !u.Removable {
		t.Fatalf("usage = %+v", u)
	}
	_, err = n.Clean(ctx, []string{pack}, nil)
	check(t, err)
	holds(t, song, "mine")
	holds(t, changed, "atad")
	if got := tree(t, pack); len(got) != 2 || exists(filepath.Join(pack, "empty")) {
		t.Errorf("left: %v", got)
	}
	if u := usageOf(t, n, pack); u != nil {
		t.Errorf("it is still offered: %+v", u)
	}
	n.Close()

	// The tool comes back.
	s = w.open("one")
	if got := states(t, s); got[0] == Damaged || got[0] == Ready {
		t.Errorf("state = %v", got[0])
	}
	w.install(s, InstallOptions{})
	holds(t, song, "mine")
}

// Without the list nobody knows what is ours.
func TestCleanSparesAPackWithoutAList(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, _ := w.ready(s)
	check(t, os.Remove(filepath.Join(pack, filesName)))
	s.Close()
	_, err := w.later().Clean(ctx, []string{pack}, nil)
	key(t, err, "clean.needed")
}

// swapped puts other content of the same size in the place of a file of ours, with any time.
// Windows keeps the time of what is copied, and tuned weights are as large as the original.
func swapped(t *testing.T, pack string, old time.Time) (file string) {
	t.Helper()
	file = breakPack(t, pack)
	check(t, os.Chtimes(file, old, old))
	return file
}

func TestAFileOfTheSameSizeWithAnOldTimeIsNotOurs(t *testing.T) {
	old := time.Now().Add(-10 * 24 * time.Hour)
	t.Run("repair", func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		pack, _ := w.ready(s)
		swapped(t, pack, old)
		w.install(s, InstallOptions{Repair: true})
		holds(t, filepath.Join(pack+"-kept", "lib", "data.txt"), "atad")
		if got := tree(t, pack+"-kept"); len(got) != 1 {
			t.Errorf("kept: %v", got)
		}
	})
	t.Run("clean", func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		pack, _ := w.ready(s)
		file := swapped(t, pack, old)
		s.Close()
		_, err := w.later().Clean(ctx, []string{pack}, nil)
		check(t, err)
		holds(t, file, "atad")
		if got := tree(t, pack); len(got) != 1 {
			t.Errorf("left: %v", got)
		}
	})
	t.Run("move", func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		pack, _ := w.ready(s)
		from := filepath.Dir(pack)
		aside := filepath.Join(from, ".staging-other-0123456789abcdef", "old")
		check(t, os.MkdirAll(filepath.Dir(aside), 0o755))
		check(t, copyTree(ctx, pack, aside, fetch.NewMeter(nil, fetch.Progress{})))
		swapped(t, aside, old)
		check(t, s.MoveLocation(ctx, Components, filepath.Join(w.home, "to"), MoveOptions{}))
		holds(t, filepath.Join(from, "other-0123456789abcdef-kept", "lib", "data.txt"), "atad")
	})
}

// oldList writes the list as versions before the times did.
func oldList(t *testing.T, pack string) {
	t.Helper()
	files, err := packFiles(pack)
	check(t, err)
	for n := range files {
		files[n].Modified = 0
	}
	check(t, osfs.WriteJSON(ctx, filepath.Join(pack, filesName), map[string]any{"schema_version": 1, "files": files}))
}

// Another time, or none in the list, costs a hash and keeps nothing of ours.
func TestOurFilesWithOtherTimesAreStillOurs(t *testing.T) {
	for name, edit := range map[string]func(t *testing.T, pack string){
		"old list": oldList,
		"other times": func(t *testing.T, pack string) {
			for name := range entries {
				check(t, os.Chtimes(filepath.Join(pack, filepath.FromSlash(name)), time.Now(), modified.Add(time.Second)))
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			s := w.open("one")
			w.install(s, InstallOptions{})
			pack, _ := w.ready(s)
			edit(t, pack)
			s.Close()
			_, err := w.later().Clean(ctx, []string{pack}, nil)
			check(t, err)
			if exists(pack) {
				t.Errorf("left: %v", tree(t, pack))
			}
		})
	}
}

// The same pack, installed by an older version in one of the folders.
func TestMovePacksWithListsOfDifferentVersions(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		for _, older := range []string{"source", "target"} {
			w := newWorld(t)
			s := w.open("one")
			w.install(s, InstallOptions{})
			pack, _ := w.ready(s)
			to := filepath.Join(w.home, "to")
			there := filepath.Join(to, filepath.Base(pack))
			check(t, os.MkdirAll(to, 0o755))
			check(t, copyTree(ctx, pack, there, fetch.NewMeter(nil, fetch.Progress{})))
			oldList(t, map[string]string{"source": pack, "target": there}[older])
			check(t, s.MoveLocation(ctx, Components, to, MoveOptions{}))
			w.ready(s)
			if exists(pack) {
				t.Errorf("the one with the list of the %s is still there", older)
			}
		}
	})
}

// Somebody keeps the folder of a pack on another disk and has a link in its place.
func TestAPackBehindALink(t *testing.T) {
	linked := func(t *testing.T) (w *world, s *Store, pack, elsewhere string) {
		w = newWorld(t)
		s = w.open("one")
		w.install(s, InstallOptions{})
		pack, _ = w.ready(s)
		elsewhere = filepath.Join(w.home, "elsewhere")
		check(t, os.Rename(pack, elsewhere))
		linkTo(t, elsewhere, pack)
		put(t, filepath.Join(elsewhere, "song"), "mine")
		return w, s, pack, elsewhere
	}
	t.Run("repair", func(t *testing.T) {
		w, s, pack, elsewhere := linked(t)
		breakPack(t, pack)
		before := len(tree(t, elsewhere))
		w.install(s, InstallOptions{Repair: true})
		holds(t, filepath.Join(pack+"-kept", "song"), "mine")
		if got := tree(t, elsewhere); len(got) != before {
			t.Errorf("the real folder has %v", got)
		}
		if left, _ := filepath.Glob(filepath.Join(filepath.Dir(pack), ".staging-*")); len(left) > 0 {
			t.Errorf("left: %v", left)
		}
		if u := usageOf(t, s, pack+"-kept"); u != nil && u.Removable {
			t.Error("the folder elsewhere is offered")
		}
	})
	t.Run("move after a killed repair", func(t *testing.T) {
		w, s, pack, elsewhere := linked(t)
		from := filepath.Dir(pack)
		staging := filepath.Join(from, ".staging-"+filepath.Base(pack))
		check(t, os.MkdirAll(staging, 0o755))
		check(t, os.Rename(pack, filepath.Join(staging, "old")))
		before := len(tree(t, elsewhere))
		check(t, s.MoveLocation(ctx, Components, filepath.Join(w.home, "to"), MoveOptions{}))
		holds(t, filepath.Join(pack+"-kept", "song"), "mine")
		if got := tree(t, elsewhere); len(got) != before {
			t.Errorf("the real folder has %v", got)
		}
	})
	t.Run("clean", func(t *testing.T) {
		w, s, pack, elsewhere := linked(t)
		s.Close()
		n := w.later()
		_, err := n.Clean(ctx, []string{pack}, nil)
		check(t, err)
		holds(t, filepath.Join(pack, "song"), "mine") // Still to be found.
		if got := tree(t, elsewhere); len(got) != 1 {
			t.Errorf("left: %v", got)
		}
	})
}

func TestMoveDoesNotClaimAModelThatWasThere(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		to := filepath.Join(w.home, "theirs")
		own := put(t, filepath.Join(to, "sub", "m.bin"), string(weights))
		check(t, s.MoveLocation(ctx, Models, to, MoveOptions{}))
		w.ready(s)
		s.Close()
		n := w.later()
		if u := usageOf(t, n, own); u == nil || u.Removable {
			t.Errorf("usage = %+v", u)
		}
		_, err := n.Clean(ctx, []string{own}, nil)
		key(t, err, "clean.needed")
	})
}

// A copy that an interrupted move made is still ours when it goes on.
func TestAnInterruptedMoveStillKnowsItsCopies(t *testing.T) {
	old := sameDisk
	sameDisk = func(string, string) bool { return false }
	defer func() { sameDisk = old }()
	w := newWorld(t)
	s, other := w.open("one"), w.open("two")
	w.install(s, InstallOptions{})
	to := filepath.Join(w.home, "to")
	short, cancel := context.WithCancel(ctx)
	defer cancel()
	err := s.MoveLocation(short, Models, to, MoveOptions{Progress: func(p fetch.Progress) {
		if p.Stage == "waiting" {
			cancel()
		}
	}})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
	other.Close()
	check(t, s.MoveLocation(ctx, Models, to, MoveOptions{}))
	known, err := s.verified()
	check(t, err)
	if !known[filepath.Join(to, "sub", "m.bin")].Installed {
		t.Error("our own copy counts as the user's")
	}
}

func TestAModelThatTheUserPutBackIsTheirs(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	_, model := w.ready(s)
	check(t, os.Remove(model))
	put(t, model, string(weights))
	w.install(s, InstallOptions{})
	known, err := s.verified()
	check(t, err)
	if known[model].Installed {
		t.Error("it counts as installed by us")
	}
}

func TestReplacingAModelKeepsTheOldOne(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	model := put(t, filepath.Join(w.home, "models", "sub", "m.bin"), "mine")
	replace := InstallOptions{Repair: true, Replace: true}
	good := w.files["m.bin"]
	delete(w.files, "m.bin")
	key(t, s.Install(ctx, "all", replace), "network.allFailed")
	holds(t, model, "mine") // Nothing to put in its place.
	w.files["m.bin"] = good
	w.install(s, replace)
	holds(t, filepath.Join(w.home, "models", "sub", "m-replaced.bin"), "mine")
	put(t, model, "another")
	w.install(s, replace)
	holds(t, filepath.Join(w.home, "models", "sub", "m-replaced-2.bin"), "another")
}

func TestReplacingAModelInAnotherFolder(t *testing.T) {
	for name, choose := range map[string]bool{"chosen": true, "only read": false} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			s := w.open("one")
			second := filepath.Join(w.home, "second")
			theirs := put(t, filepath.Join(second, "sub", "m.bin"), string(weights))
			if choose {
				check(t, s.ChooseFile(ctx, "model", theirs))
			} else {
				check(t, s.ReadLocation(ctx, Models, second, nil))
			}
			put(t, theirs, "mine")
			key(t, s.Install(ctx, "all", InstallOptions{Repair: true}), "file.wrong")
			w.install(s, InstallOptions{Repair: true, Replace: true})
			holds(t, theirs, "mine")
			if _, now := w.ready(s); now != filepath.Join(w.home, "models", "sub", "m.bin") {
				t.Errorf("the model is at %s", now)
			}
			list, err := s.Status("all")
			check(t, err)
			if list[1].Chosen {
				t.Error("the replaced file is still the chosen one")
			}
		})
	}
}

// Ours may be repaired unasked. That does not go for the user's in the other folder.
func TestRepairAsksForEachFolder(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	_, ours := w.ready(s)
	first := filepath.Join(w.home, "first")
	theirs := put(t, filepath.Join(first, "sub", "m.bin"), "mine")
	check(t, s.SetLocation(ctx, Models, first, true, nil))
	check(t, os.Truncate(ours, 10))
	info, err := os.Stat(ours)
	check(t, err)
	check(t, s.changeVerified(ctx, func(known map[string]verified) error {
		known[ours] = verified{Size: 10, Modified: info.ModTime().UnixNano(), Installed: true}
		return nil
	}))
	key(t, s.Install(ctx, "all", InstallOptions{Repair: true}), "file.wrong")
	holds(t, theirs, "mine")
}

func TestMovingPacksKeepsWhatIsBesideThem(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		pack, _ := w.ready(s)
		from, to := filepath.Dir(pack), filepath.Join(w.home, "to")
		song := put(t, filepath.Join(from, ".downloads", "album", "song.mp3"), "mine")
		cache := put(t, filepath.Join(from, ".downloads", "0123456789abcdef", "x.part"), "cache")
		staging := filepath.Join(from, ".staging-other-0123456789abcdef")
		half := put(t, filepath.Join(staging, "pack", "half"), "ours")
		check(t, copyTree(ctx, pack, filepath.Join(staging, "old"), fetch.NewMeter(nil, fetch.Progress{})))
		put(t, filepath.Join(staging, "old", "output", "song.mp3"), "mine too")
		own := put(t, filepath.Join(from, ".staging-mine", "pack", "x"), "not ours")
		put(t, filepath.Join(pack, "output", "x"), "inside")
		check(t, s.MoveLocation(ctx, Components, to, MoveOptions{}))
		w.ready(s)
		holds(t, song, "mine")
		kept := filepath.Join(from, "other-0123456789abcdef-kept")
		holds(t, filepath.Join(kept, "output", "song.mp3"), "mine too")
		holds(t, own, "not ours")
		holds(t, filepath.Join(to, filepath.Base(pack), "output", "x"), "inside")
		if exists(cache) || exists(half) || len(tree(t, staging)) > 0 || len(tree(t, kept)) != 1 {
			t.Errorf("left: %v", tree(t, from))
		}
	})
}

func TestBundleOverwritesNothing(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	folder := filepath.Join(w.home, "usb")
	sums := put(t, filepath.Join(folder, "SHA256SUMS.txt"), "mine")
	served := w.served.Load()
	_, err := s.CreateBundle(ctx, folder, CreateOptions{Version: "1"})
	key(t, err, "move.conflict")
	holds(t, sums, "mine")
	if w.served.Load() != served {
		t.Error("it was downloaded before")
	}
	check(t, os.Remove(sums))
	list := put(t, filepath.Join(folder, "one-offline-1-"+s.platform+".json"), `{"mine":1}`)
	_, err = s.CreateBundle(ctx, folder, CreateOptions{Version: "1"})
	key(t, err, "move.conflict")
	holds(t, list, `{"mine":1}`)
	check(t, os.Remove(list))

	part := put(t, filepath.Join(folder, "models", "sub", "m.bin.part"), "of a browser")
	copying := put(t, filepath.Join(folder, "models", "sub", "m.bin.copying"), "something")
	_, err = s.CreateBundle(ctx, folder, CreateOptions{Version: "1"})
	check(t, err)
	holds(t, part, "of a browser")
	holds(t, copying, "something")

	// Sums of an earlier bundle, or the beginning of them, are ours. So is half a copy.
	check(t, os.Remove(filepath.Join(folder, "models", "sub", "m.bin")))
	put(t, copying, string(weights[:1000]))
	put(t, part, string(weights[:2000]))
	_, err = s.CreateBundle(ctx, folder, CreateOptions{Version: "2"})
	check(t, err)
	if exists(copying) || exists(part) {
		t.Errorf("left: %v", tree(t, folder))
	}
	data, err := os.ReadFile(sums)
	check(t, err)
	put(t, sums, string(data[:10]))
	_, err = s.CreateBundle(ctx, folder, CreateOptions{Version: "2"})
	check(t, err)
	holds(t, sums, string(data))
}

func TestFetchModelSparesAPartialFileOfAnotherProgram(t *testing.T) {
	good := random(5, 300<<10)
	for name, sha := range map[string]string{"unknown": "", "published": pin("", good).SHA256} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			s := w.open("one")
			path := filepath.Join(w.home, "models", "loras", "x.bin")
			part := put(t, fetch.PartOf(path), "of a browser")
			_, err := s.FetchModel(ctx, UserFile{URLs: []string{source(t, good, sha)}, Path: "loras/x.bin"})
			check(t, err)
			holds(t, path, string(good))
			if sha != "" {
				part += "-kept" // We went on with it, and then it was not ours.
			}
			holds(t, part, "of a browser")
			if got := tree(t, filepath.Dir(path)); len(got) != 2 {
				t.Errorf("left: %v", got)
			}
		})
	}
}

func TestMoveSparesAFileInPlaceOfALink(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s, other := w.open("one"), w.open("two")
		w.install(s, InstallOptions{})
		_, model := w.ready(s)
		alias := filepath.Join(w.home, "models", "alias.bin")
		linkTo(t, model, alias)
		check(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "to"), MoveOptions{Own: true, Progress: func(p fetch.Progress) {
			if p.Stage == "waiting" {
				check(t, os.Remove(alias))
				put(t, alias, "a real file now")
				other.Close()
			}
		}}))
		holds(t, alias, "a real file now")
	})
}

func TestMoveSparesWhatCameIntoTheNewPackMeanwhile(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s, other := w.open("one"), w.open("two")
		w.install(s, InstallOptions{})
		pack, _ := w.ready(s)
		to := filepath.Join(w.home, "to")
		there := filepath.Join(to, filepath.Base(pack))
		check(t, os.MkdirAll(to, 0o755))
		check(t, copyTree(ctx, pack, there, fetch.NewMeter(nil, fetch.Progress{})))
		own := put(t, filepath.Join(pack, "output", "a"), "a") // The one there lacks it.
		song := filepath.Join(there, "output", "song.mp3")
		err := s.MoveLocation(ctx, Components, to, MoveOptions{Progress: func(p fetch.Progress) {
			if p.Stage == "waiting" {
				put(t, song, "mine")
				other.Close()
			}
		}})
		key(t, err, "move.conflict")
		holds(t, song, "mine")
		holds(t, own, "a")
		w.ready(s)
	})
}

// A copy that is out of date goes, but not with what somebody put into it.
func TestMoveSparesWhatCameIntoItsCopyMeanwhile(t *testing.T) {
	old := sameDisk
	sameDisk = func(string, string) bool { return false }
	defer func() { sameDisk = old }()
	for name, add := range map[string]bool{"nothing": false, "a song": true} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			s, other := w.open("one"), w.open("two")
			w.install(s, InstallOptions{})
			pack, _ := w.ready(s)
			to := filepath.Join(w.home, "to")
			there := filepath.Join(to, filepath.Base(pack))
			check(t, s.MoveLocation(ctx, Components, to, MoveOptions{Progress: func(p fetch.Progress) {
				if p.Stage == "waiting" {
					put(t, filepath.Join(pack, "new"), "new")
					if add {
						put(t, filepath.Join(there, "song"), "mine")
					}
					other.Close()
				}
			}}))
			holds(t, filepath.Join(pack, "new"), "new")
			if add {
				holds(t, filepath.Join(there, "song"), "mine")
			} else if exists(there) {
				t.Errorf("left: %v", strings.Join(tree(t, there), " "))
			}
		})
	}
}
