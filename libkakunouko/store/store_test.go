package store

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"bytes"
	"cmp"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ulikunitz/xz"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/internal/osfs"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

var ctx = context.Background()

func random(seed int64, n int) []byte {
	b := make([]byte, n)
	rand.New(rand.NewSource(seed)).Read(b)
	return b
}

var (
	modified = time.Date(2025, 1, 2, 3, 4, 6, 0, time.UTC)
	program  = random(1, 700<<10)
	weights  = random(2, 900<<10)
	entries  = map[string][]byte{"bin/tool": program, "lib/data.txt": []byte("data"), "lib/deep/er/x": []byte("x")}
)

func tarball(t *testing.T, format, prefix string) []byte {
	t.Helper()
	var buf bytes.Buffer
	var out interface {
		Write([]byte) (int, error)
		Close() error
	} = gzip.NewWriter(&buf)
	if format == "tar.xz" {
		w, err := xz.NewWriter(&buf)
		if err != nil {
			t.Fatal(err)
		}
		out = w
	}
	w := tar.NewWriter(out)
	for name, data := range entries {
		w.WriteHeader(&tar.Header{Name: prefix + name, Mode: 0o755, Size: int64(len(data)), ModTime: modified})
		w.Write(data)
	}
	if runtime.GOOS != "windows" {
		w.WriteHeader(&tar.Header{Name: prefix + "bin/alias", Typeflag: tar.TypeSymlink, Linkname: "tool"})
	}
	if err := errors.Join(w.Close(), out.Close()); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func zipped(t *testing.T) []byte {
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for name, data := range entries {
		f, _ := w.Create("top/" + name)
		f.Write(data)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func pin(name string, data []byte) lock.File {
	sum := sha256.Sum256(data)
	return lock.File{Name: name, Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
}

// world is one computer with a server that has a pack in two parts and a model.
type world struct {
	t       *testing.T
	home    string
	files   map[string][]byte
	served  atomic.Int64 // bodies sent
	delay   atomic.Int64 // nanoseconds before each answer
	server  *httptest.Server
	lock    *lock.Lock
	fetcher *fetch.Fetcher
}

// shortFolder is a t.TempDir without the name of the test: on Windows the folder for packs
// may not have a long path.
func shortFolder(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "k")
	check(t, err)
	t.Cleanup(func() {
		err := os.RemoveAll(dir)
		for i := 0; i < 20 && err != nil && osfs.Denied(err); i++ { // By a virus scan, or a program that just ended.
			time.Sleep(100 * time.Millisecond)
			err = os.RemoveAll(dir)
		}
		if err != nil {
			t.Error(err)
		}
	})
	return dir
}

func newWorld(t *testing.T) *world {
	w := &world{t: t, home: shortFolder(t), files: map[string][]byte{}, fetcher: fetch.New("test")}
	w.server = httptest.NewServer(http.HandlerFunc(func(res http.ResponseWriter, r *http.Request) {
		data, ok := w.files[path.Base(r.URL.Path)]
		if !ok {
			http.NotFound(res, r)
			return
		}
		time.Sleep(time.Duration(w.delay.Load()))
		w.served.Add(1)
		res.Header().Set("Content-Type", "application/octet-stream")
		http.ServeContent(res, r, "", time.Time{}, bytes.NewReader(data))
	}))
	t.Cleanup(w.server.Close)
	platform, err := Platform()
	if err != nil {
		t.Skip(err)
	}
	archive := tarball(t, "tar.gz", "")
	half := len(archive) / 2
	w.files["p.part01"], w.files["p.part02"], w.files["m.bin"] = archive[:half], archive[half:], weights
	w.lock = &lock.Lock{App: "one", Components: []lock.Component{
		{ID: "pack", Version: "1", Platform: platform, Kind: lock.Pack, License: "x", Format: "tar.gz",
			Files:   []lock.File{pin("p.part01", archive[:half]), pin("p.part02", archive[half:])},
			Sources: []lock.Source{{Type: "url", Base: "https://example.invalid/"}},
			Checks:  []string{"bin/tool", "lib/data.txt"},
			Adopt:   []lock.Receipt{{Receipt: "installed.json", Field: "id", Value: "old"}}},
		{ID: "model", Version: "1", Platform: lock.Any, Kind: lock.Model, License: "x", Path: "sub/m.bin",
			Files:   []lock.File{pin("m.bin", weights)},
			Sources: []lock.Source{{Type: "huggingface", Repo: "o/r", Revision: strings.Repeat("a", 40), File: "m.bin"}}},
	}, Features: []lock.Feature{{ID: "all", Components: []string{"pack", "model"}}}}
	return w
}

func (w *world) open(app string) *Store {
	w.t.Helper()
	l := *w.lock
	l.App = app
	s, err := Open(ctx, Options{Root: filepath.Join(w.home, "root"), Models: filepath.Join(w.home, "models"), Lock: &l, Version: "1.0.0", Fetcher: w.fetcher})
	if err != nil {
		w.t.Fatal(err)
	}
	w.t.Cleanup(s.Close)
	if err := s.SetMirrors(ctx, Mirrors{Models: w.server.URL, Packs: w.server.URL}); err != nil {
		w.t.Fatal(err)
	}
	return s
}

func (w *world) install(s *Store, o InstallOptions) {
	w.t.Helper()
	if err := s.Install(ctx, "all", o); err != nil {
		w.t.Fatal(err)
	}
	w.ready(s)
}

func states(t *testing.T, s *Store) [2]State {
	t.Helper()
	list, err := s.Status("all")
	if err != nil {
		t.Fatal(err)
	}
	return [2]State{list[0].State, list[1].State}
}

func (w *world) ready(s *Store) (pack, model string) {
	w.t.Helper()
	if got := states(w.t, s); got != [2]State{Ready, Ready} {
		w.t.Fatalf("states = %v", got)
	}
	pack, err := s.Path("pack")
	if err != nil {
		w.t.Fatal(err)
	}
	for name, want := range entries {
		if got, err := os.ReadFile(filepath.Join(pack, filepath.FromSlash(name))); err != nil || !bytes.Equal(got, want) {
			w.t.Errorf("%s: wrong content, %v", name, err)
		}
	}
	model, err = s.Path("model")
	if err != nil {
		w.t.Fatal(err)
	}
	if got, err := os.ReadFile(model); err != nil || !bytes.Equal(got, weights) {
		w.t.Errorf("wrong model, %v", err)
	}
	return pack, model
}

func key(t *testing.T, err error, want string) {
	t.Helper()
	if fault.Key(err) != want {
		t.Errorf("got %v, want %s", err, want)
	}
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestInstallOnceForAllTools(t *testing.T) {
	w := newWorld(t)
	one, two := w.open("one"), w.open("two")
	if got := states(t, one); got != [2]State{Missing, Missing} {
		t.Fatalf("states = %v", got)
	}
	w.install(one, InstallOptions{})
	served := w.served.Load()
	w.install(two, InstallOptions{})
	w.install(one, InstallOptions{})
	if w.served.Load() != served {
		t.Error("something was downloaded twice")
	}
	pack, _ := w.ready(one)
	info, err := os.Stat(filepath.Join(pack, "bin", "tool"))
	if err != nil || !info.ModTime().Equal(modified) || runtime.GOOS != "windows" && info.Mode()&0o111 == 0 {
		t.Errorf("time or mode was lost: %v, %v", info, err)
	}
	if runtime.GOOS != "windows" {
		if to, err := os.Readlink(filepath.Join(pack, "bin", "alias")); err != nil || to != "tool" {
			t.Errorf("link = %q, %v", to, err)
		}
	}
	left, _ := filepath.Glob(filepath.Join(w.home, "root", "components", ".*", "*"))
	if len(left) > 0 {
		t.Errorf("left behind: %v", left)
	}
}

func TestOtherFormatsAndTopFolder(t *testing.T) {
	for format, data := range map[string][]byte{"tar.xz": tarball(t, "tar.xz", "top/"), "zip": zipped(t), "tar.gz": tarball(t, "tar.gz", "top/")} {
		t.Run(format, func(t *testing.T) {
			w := newWorld(t)
			c := &w.lock.Components[0]
			w.files["p"], c.Format, c.Files = data, format, []lock.File{pin("p", data)}
			s := w.open("one")
			w.install(s, InstallOptions{})
			w.install(s, InstallOptions{Repair: true}) // Its file list fits the stripped folder.
			if n := w.served.Load(); n != 2 {
				t.Errorf("%d downloads", n)
			}
		})
	}
}

func TestRepair(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, model := w.ready(s)

	// Same size, so only hashing finds it. The time of the model gives it away.
	check(t, os.WriteFile(filepath.Join(pack, "lib", "data.txt"), []byte("atad"), 0o644))
	changed := bytes.Clone(weights)
	changed[0]++
	check(t, os.WriteFile(model, changed, 0o644))
	check(t, os.Chtimes(model, time.Now(), time.Now().Add(time.Hour)))
	if got := states(t, s); got != [2]State{Ready, Unverified} {
		t.Errorf("states = %v", got)
	}
	key(t, s.Install(ctx, "all", InstallOptions{}), "file.wrong")
	key(t, s.Install(ctx, "all", InstallOptions{Repair: true}), "file.wrong") // Somebody wrote it.
	w.install(s, InstallOptions{Repair: true, Replace: true})

	check(t, os.Remove(filepath.Join(pack, "bin", "tool")))
	check(t, os.Truncate(model, 10))
	if got := states(t, s); got != [2]State{Damaged, Damaged} {
		t.Errorf("states = %v", got)
	}
	w.install(s, InstallOptions{Repair: true, Replace: true})
}

func TestModelsOfTheUser(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	model := filepath.Join(w.home, "models", "sub", "m.bin")
	check(t, os.MkdirAll(filepath.Dir(model), 0o755))
	check(t, os.WriteFile(model, weights, 0o644))
	if got := states(t, s); got[1] != Unverified {
		t.Errorf("state = %v", got[1])
	}
	w.install(s, InstallOptions{})
	if w.served.Load() != 2 {
		t.Error("a model that was there was downloaded")
	}

	// A different file of theirs is never replaced without asking.
	theirs := []byte("mine")
	check(t, os.WriteFile(model, theirs, 0o644))
	key(t, s.Install(ctx, "all", InstallOptions{Repair: true}), "file.wrong")
	if got, _ := os.ReadFile(model); !bytes.Equal(got, theirs) {
		t.Fatal("the file of the user is gone")
	}
	w.install(s, InstallOptions{Repair: true, Replace: true})

	// One file kept elsewhere.
	other := filepath.Join(w.home, "elsewhere.bin")
	check(t, os.Rename(model, other))
	key(t, s.ChooseFile(ctx, "model", w.t.TempDir()), "file.wrong")
	check(t, s.ChooseFile(ctx, "model", other))
	w.install(s, InstallOptions{})
	if got, err := s.Path("model"); err != nil || got != other {
		t.Errorf("path = %s, %v", got, err)
	}
	check(t, os.Rename(other, other+"2"))
	if got := states(t, s); got[1] != Missing {
		t.Errorf("state = %v", got[1])
	}
}

func TestAdopt(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	old := filepath.Join(w.home, "old install")
	for name, data := range entries {
		file := filepath.Join(old, filepath.FromSlash(name))
		check(t, os.MkdirAll(filepath.Dir(file), 0o755))
		check(t, os.WriteFile(file, data, 0o644))
	}
	receipt := filepath.Join(old, "installed.json")
	check(t, os.WriteFile(receipt, []byte(`{"id":"other"}`), 0o644))
	if ok, err := s.Adopt(ctx, "pack", old); ok || err != nil {
		t.Errorf("other content: %v, %v", ok, err)
	}
	check(t, os.WriteFile(receipt, []byte(`{"id":"old"}`), 0o644))
	if ok, err := s.Adopt(ctx, "pack", old); !ok || err != nil {
		t.Fatalf("got %v, %v", ok, err)
	}
	w.install(s, InstallOptions{})
	if got, _ := s.Path("pack"); got != old {
		t.Errorf("path = %s", got)
	}
	if w.served.Load() != 1 {
		t.Errorf("%d downloads, only the model was missing", w.served.Load())
	}
	check(t, os.RemoveAll(old))
	if got := states(t, s); got[0] != Missing {
		t.Errorf("state = %v", got[0])
	}
}

func TestDisconnectedDisk(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	disk := filepath.Join(w.home, "disk")
	check(t, s.SetLocation(ctx, Models, disk, false, nil))
	check(t, s.SetLocation(ctx, Components, filepath.Join(disk, "packs"), false, nil))
	w.install(s, InstallOptions{})
	served := w.served.Load()
	check(t, os.Rename(disk, disk+"-away"))
	check(t, os.Mkdir(disk, 0o755)) // An empty mount point remains.
	if got := states(t, s); got != [2]State{Offline, Offline} {
		t.Errorf("states = %v", got)
	}
	key(t, s.Install(ctx, "all", InstallOptions{}), "location.offline")
	key(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "new"), MoveOptions{}), "location.offline")
	check(t, os.Remove(disk))
	check(t, os.Rename(disk+"-away", disk))
	w.ready(s)
	if w.served.Load() != served {
		t.Error("something was downloaded again")
	}
}

func TestSecondFolderKeepsTheFirst(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	_, model := w.ready(s)
	big := filepath.Join(w.home, "big")
	check(t, s.SetLocation(ctx, Models, big, true, nil))
	if _, now := w.ready(s); now != model {
		t.Errorf("model = %s", now)
	}
	all, err := s.Locations()
	if err != nil || len(all[Models]) != 2 || all[Models][0].Path != big || !all[Models][0].Connected || all[Models][0].Free == nil {
		t.Errorf("locations = %+v, %v", all[Models], err)
	}
	check(t, os.Remove(model))
	w.install(s, InstallOptions{})
	if _, now := w.ready(s); now != filepath.Join(big, "sub", "m.bin") {
		t.Errorf("new download went to %s", now)
	}
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "third"), false, nil))
	if got := states(t, s); got[1] != Missing {
		t.Errorf("state = %v", got[1])
	}
}

// Both ways to move: a rename on one disk, and a copy between two.
func eachMove(t *testing.T, run func(t *testing.T)) {
	t.Run("same disk", run)
	t.Run("other disk", func(t *testing.T) {
		old := sameDisk
		sameDisk = func(string, string) bool { return false }
		defer func() { sameDisk = old }()
		run(t)
	})
}

func TestMove(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		served := w.served.Load()
		oldPack, oldModel := w.ready(s)
		theirs := filepath.Join(w.home, "models", "theirs.bin")
		check(t, os.WriteFile(theirs, []byte("mine"), 0o644))
		packs, models := filepath.Join(w.home, "new", "packs"), filepath.Join(w.home, "new", "models")
		seen, err := s.CheckLocation(Models, models)
		check(t, err)
		if seen.Installed != int64(len(weights)) || seen.Own != 4 || seen.Free == nil {
			t.Errorf("before moving = %+v", seen)
		}
		if _, err := os.Lstat(models); err == nil {
			t.Error("checking created the folder")
		}
		check(t, s.MoveLocation(ctx, Components, packs, MoveOptions{}))
		check(t, s.MoveLocation(ctx, Models, models, MoveOptions{}))
		pack, model := w.ready(s)
		if !strings.HasPrefix(pack, packs) || !strings.HasPrefix(model, models) {
			t.Errorf("now at %s and %s", pack, model)
		}
		for _, old := range []string{oldPack, oldModel, filepath.Dir(oldPack)} {
			if _, err := os.Lstat(old); err == nil {
				t.Errorf("%s is still there", old)
			}
		}
		if got, _ := os.ReadFile(theirs); string(got) != "mine" {
			t.Error("a file of the user was moved without asking")
		}
		all, _ := s.Locations()
		if len(all[Models]) != 2 || len(all[Components]) != 1 {
			t.Errorf("locations = %+v", all)
		}
		w.install(s, InstallOptions{Repair: true})
		if w.served.Load() != served {
			t.Error("something was downloaded again")
		}
		// The same again, this time with everything.
		check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "models"), true, nil))
		check(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "last"), MoveOptions{Own: true}))
		if got, _ := os.ReadFile(filepath.Join(w.home, "last", "theirs.bin")); string(got) != "mine" {
			t.Error("the file of the user did not come along")
		}
		w.ready(s)
	})
}

func TestMoveKeepsAnUnfinishedDownload(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	model := filepath.Join(w.home, "models", "sub", "m.bin")
	check(t, os.MkdirAll(filepath.Dir(model), 0o755))
	check(t, os.WriteFile(fetch.PartOf(model), weights[:500<<10], 0o644))
	check(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "new"), MoveOptions{}))
	list, _ := s.Status("all")
	if list[1].State != Partial || list[1].Download != 400<<10 {
		t.Errorf("status = %+v", list[1])
	}
}

func TestMoveRefusals(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		key(t, s.MoveLocation(ctx, Models, filepath.Join(w.home, "models", "inner"), MoveOptions{}), "location.nested")
		to := filepath.Join(w.home, "taken")
		check(t, os.MkdirAll(filepath.Join(to, "sub"), 0o755))
		check(t, os.WriteFile(filepath.Join(to, "sub", "m.bin"), []byte("other"), 0o644))
		key(t, s.MoveLocation(ctx, Models, to, MoveOptions{}), "move.conflict")
		w.ready(s)
		if got, _ := os.ReadFile(filepath.Join(to, "sub", "m.bin")); string(got) != "other" {
			t.Error("the other file is gone")
		}
	})
}

func TestMoveWaitsForOtherToolsAndCanBeCancelled(t *testing.T) {
	eachMove(t, func(t *testing.T) {
		w := newWorld(t)
		one, two := w.open("one"), w.open("two")
		w.install(one, InstallOptions{})
		short, cancel := context.WithCancel(ctx)
		waiting := func(p fetch.Progress) {
			if p.Stage == "waiting" {
				w.ready(one) // Status goes on meanwhile.
				cancel()
			}
		}
		to := filepath.Join(w.home, "new")
		if err := one.MoveLocation(short, Models, to, MoveOptions{Progress: waiting}); !errors.Is(err, context.Canceled) {
			t.Fatalf("got %v", err)
		}
		if _, model := w.ready(two); strings.HasPrefix(model, to) {
			t.Error("the model was taken away from a running tool")
		}
		two.Close()
		check(t, one.MoveLocation(ctx, Models, to, MoveOptions{}))
		if _, model := w.ready(one); !strings.HasPrefix(model, to) {
			t.Errorf("model = %s", model)
		}
	})
}

func TestNewerAndUnknownSettings(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	file := filepath.Join(w.home, "root", "settings.json")
	var fields map[string]any
	data, _ := os.ReadFile(file)
	check(t, json.Unmarshal(data, &fields))
	fields["later"] = "keep"
	data, _ = json.Marshal(fields)
	check(t, os.WriteFile(file, data, 0o644))
	check(t, s.SetLocation(ctx, Models, filepath.Join(w.home, "m"), true, nil))
	if data, _ = os.ReadFile(file); !strings.Contains(string(data), `"later"`) {
		t.Error("a field of a newer version was dropped")
	}
	check(t, os.WriteFile(file, []byte(`{"schema_version":2}`), 0o644))
	_, err := s.Status("all")
	key(t, err, "store.newer")
}

func TestAppsRememberTwoVersions(t *testing.T) {
	w := newWorld(t)
	root := filepath.Join(w.home, "root")
	for _, v := range []string{"1.0.0", "1.1.0", "1.1.0", "1.2.0"} {
		s, err := Open(ctx, Options{Root: root, Models: w.home, Lock: w.lock, LockPath: "/x/lock.json", Version: v, Fetcher: w.fetcher})
		check(t, err)
		s.Close()
	}
	var app struct{ Versions []appVersion }
	data, err := os.ReadFile(filepath.Join(root, "apps", "one.json"))
	check(t, err)
	check(t, json.Unmarshal(data, &app))
	if len(app.Versions) != 2 || app.Versions[0].Version != "1.2.0" || app.Versions[1].Version != "1.1.0" || len(app.Versions[0].Needs) != 2 {
		t.Errorf("got %+v", app)
	}
	if got, err := AppLock(root, "one"); err != nil || got != "/x/lock.json" {
		t.Errorf("lock = %s, %v", got, err)
	}
}

// The helper is a second process that installs or moves in the same folders.
func TestHelperProcess(t *testing.T) {
	home := os.Getenv("STORE_TEST_HOME")
	if home == "" {
		t.Skip("only as a child")
	}
	var l lock.Lock
	check(t, json.Unmarshal([]byte(os.Getenv("STORE_TEST_LOCK")), &l))
	s, err := Open(ctx, Options{Root: filepath.Join(home, "root"), Models: filepath.Join(home, "models"), Lock: &l, Version: "1", Fetcher: fetch.New("test")})
	check(t, err)
	defer s.Close()
	report := func(p fetch.Progress) { fmt.Printf("@%s %s\n", p.Stage, p.Component) }
	if to := os.Getenv("STORE_TEST_MOVE"); to != "" {
		if os.Getenv("STORE_TEST_NEAR") == "" {
			sameDisk = func(string, string) bool { return false }
		}
		if step, err := strconv.Atoi(os.Getenv("STORE_TEST_STEP")); err == nil {
			osfs.Before = killAt(step)
		}
		useWait = time.Second
		kind := cmp.Or(os.Getenv("STORE_TEST_KIND"), Components)
		if err := s.MoveLocation(ctx, kind, to, MoveOptions{Own: true, Progress: report}); fault.Key(err) == "store.busy" {
			os.Exit(8)
		} else {
			check(t, err)
		}
		return
	}
	check(t, s.Install(ctx, "all", InstallOptions{Progress: report}))
}

func (w *world) child(env ...string) *exec.Cmd {
	data, err := json.Marshal(w.lock)
	check(w.t, err)
	cmd := exec.Command(os.Args[0], "-test.run=^TestHelperProcess$")
	cmd.Env = append(os.Environ(), append(env, "STORE_TEST_HOME="+w.home, "STORE_TEST_LOCK="+string(data))...)
	cmd.Stderr = os.Stderr
	return cmd
}

func TestProcessesInstallTogether(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.delay.Store(int64(100 * time.Millisecond))
	var all []*exec.Cmd
	for range 4 {
		c := w.child()
		check(t, c.Start())
		all = append(all, c)
	}
	for _, c := range all {
		if err := c.Wait(); err != nil {
			t.Error(err)
		}
	}
	w.ready(s)
	if n := w.served.Load(); n != 3 {
		t.Errorf("%d downloads instead of 3", n)
	}
}

// Killed at each stage, the next run must finish and nothing may look ready too early.
func TestKilled(t *testing.T) {
	kill := func(t *testing.T, c *exec.Cmd, at string) bool {
		t.Helper()
		out, err := c.StdoutPipe()
		check(t, err)
		check(t, c.Start())
		found := false
		for lines := bufio.NewScanner(out); lines.Scan(); {
			if strings.HasPrefix(lines.Text(), "@"+at) {
				found = true
				c.Process.Kill()
				break
			}
		}
		c.Wait()
		return found
	}
	for _, stage := range []string{"download pack", "verify pack", "unpack pack", "download model"} {
		t.Run(stage, func(t *testing.T) {
			w := newWorld(t)
			s := w.open("one")
			if !kill(t, w.child(), stage) {
				t.Fatal("it never got there")
			}
			for _, st := range states(t, s) {
				if st == Damaged {
					t.Error("the kill left something damaged")
				}
			}
			w.install(s, InstallOptions{})
		})
	}
	t.Run("move", func(t *testing.T) {
		w := newWorld(t)
		s := w.open("one")
		w.install(s, InstallOptions{})
		to := filepath.Join(w.home, "new")
		if !kill(t, w.child("STORE_TEST_MOVE="+to), "copy") {
			t.Fatal("it never got there")
		}
		w.ready(s)
		check(t, s.MoveLocation(ctx, Components, to, MoveOptions{}))
		if pack, _ := w.ready(s); !strings.HasPrefix(pack, to) {
			t.Errorf("pack = %s", pack)
		}
	})
}
