package store

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

// bundle lays out files as all tools have done so far. Its list is of an older kind.
func (w *world) bundle(names ...string) string {
	w.t.Helper()
	folder := filepath.Join(w.home, "离线 包")
	for _, name := range names {
		path := filepath.Join(folder, name)
		if name == "m.bin" {
			path = filepath.Join(folder, "models", "sub", name)
		}
		check(w.t, os.MkdirAll(filepath.Dir(path), 0o755))
		check(w.t, os.WriteFile(path, w.files[name], 0o644))
	}
	list := filepath.Join(folder, "one-offline-v1.json")
	check(w.t, os.WriteFile(list, []byte(`{"schema":"one-offline-bundle"}`), 0o644))
	return list
}

func tree(t *testing.T, folder string) (names []string) {
	t.Helper()
	check(t, filepath.WalkDir(folder, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && d.Name() != markerName {
			names = append(names, d.Name())
		}
		return err
	}))
	return names
}

func TestBundleImport(t *testing.T) {
	for _, reference := range []bool{false, true} {
		w := newWorld(t)
		s := w.open("one")
		list := w.bundle("p.part01", "p.part02", "m.bin")
		before := tree(t, filepath.Dir(list))
		r, err := s.InspectBundle(list)
		check(t, err)
		if !r.Ready || len(r.Missing) != 0 || r.CopyBytes != int64(len(weights)) || !r.Items[0].Included {
			t.Errorf("report = %+v", r)
		}
		var steps int
		check(t, s.ImportBundle(ctx, list, ImportOptions{Reference: reference, Progress: func(p fetch.Progress) { steps = max(steps, p.Steps) }}))
		_, model := w.ready(s)
		if inside(filepath.Dir(list), model) != reference {
			t.Errorf("reference %v: model at %s", reference, model)
		}
		if w.served.Load() != 0 || steps != 2 {
			t.Errorf("%d downloads, %d steps", w.served.Load(), steps)
		}
		if after := tree(t, filepath.Dir(list)); !slices.Equal(before, after) {
			t.Errorf("the bundle changed: %v", after)
		}
		check(t, s.ImportBundle(ctx, list, ImportOptions{Reference: reference})) // Nothing left to do.
		folder, err := s.receiving(ctx, Models)
		if err != nil || inside(filepath.Dir(list), folder) {
			t.Errorf("new downloads would go into the bundle: %s, %v", folder, err)
		}
	}
}

func TestBundleWithOnlySomeParts(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	list := w.bundle("m.bin")
	r, err := s.InspectBundle(filepath.Dir(list))
	check(t, err)
	if !r.Ready || !slices.Equal(r.Missing, []string{"pack"}) {
		t.Errorf("report = %+v", r)
	}
	check(t, s.ImportBundle(ctx, list, ImportOptions{}))
	w.install(s, InstallOptions{}) // The rest comes from the network.
	if w.served.Load() != 2 {
		t.Errorf("%d downloads", w.served.Load())
	}
}

func TestBundleRefusals(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	empty := t.TempDir()
	_, err := s.InspectBundle(empty)
	key(t, err, "bundle.empty")

	list := w.bundle("p.part01", "m.bin")
	r, err := s.InspectBundle(list)
	check(t, err)
	if r.Ready || r.Items[0].Issue == nil || r.Items[0].Issue.Key != "bundle.fileMissing" {
		t.Errorf("report = %+v", r)
	}
	key(t, s.ImportBundle(ctx, list, ImportOptions{}), "bundle.fileMissing")
	if got := states(t, s); got != [2]State{Missing, Missing} {
		t.Errorf("something was imported before the check: %v", got)
	}

	w.bundle("p.part02")
	model := filepath.Join(filepath.Dir(list), "models", "sub", "m.bin")
	check(t, os.WriteFile(model, []byte("short"), 0o644))
	key(t, s.ImportBundle(ctx, list, ImportOptions{}), "bundle.otherVersion")

	broken := bytes.Clone(weights)
	broken[5]++
	check(t, os.WriteFile(model, broken, 0o644))
	for _, reference := range []bool{false, true} {
		key(t, s.ImportBundle(ctx, list, ImportOptions{Reference: reference}), "bundle.damaged")
	}
	if left := tree(t, filepath.Join(w.home, "models")); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
	if all, _ := s.Locations(); len(all[Models]) != 1 {
		t.Errorf("a damaged bundle became a model folder: %+v", all[Models])
	}
	key(t, s.ImportBundle(ctx, list, ImportOptions{ModelFolder: filepath.Join(w.home, "old choice")}), "location.changed")
	stopped, cancel := context.WithCancel(ctx)
	cancel()
	if err := s.ImportBundle(stopped, list, ImportOptions{}); !errors.Is(err, context.Canceled) {
		t.Errorf("got %v", err)
	}
}

func TestBundleKeepsWhatIsHere(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	list := w.bundle("p.part01", "m.bin") // Incomplete, but nothing of it is needed.
	r, err := s.InspectBundle(list)
	check(t, err)
	if !r.Ready || r.CopyBytes != 0 {
		t.Errorf("report = %+v", r)
	}
	check(t, s.ImportBundle(ctx, list, ImportOptions{}))
	w.ready(s)
}

func TestBundleCreate(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	before := w.served.Load()
	folder := filepath.Join(w.home, "out")
	list, err := s.CreateBundle(ctx, folder, CreateOptions{Version: "1.0.0"})
	check(t, err)
	if n := w.served.Load() - before; n != 2 {
		t.Errorf("%d downloads, the model was here", n)
	}
	_, err = s.CreateBundle(ctx, folder, CreateOptions{Version: "1.0.0"})
	check(t, err)
	if n := w.served.Load() - before; n != 2 {
		t.Error("the second run downloaded again")
	}
	other := newWorld(t)
	other.lock = w.lock
	o := other.open("one")
	check(t, o.ImportBundle(ctx, list, ImportOptions{}))
	other.ready(o)
}

func TestUsageAndClean(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	w.install(s, InstallOptions{})
	pack, model := w.ready(s)
	all, err := s.Usage()
	check(t, err)
	if len(all) != 2 || all[0].Removable || !slices.Equal(all[0].Apps, []string{"one"}) || all[0].Size == 0 {
		t.Errorf("usage = %+v", all)
	}
	_, err = s.Clean(ctx, []string{pack}, nil)
	key(t, err, "clean.needed")

	// The next version needs other files. The previous one still counts, then no longer.
	next := *w.lock
	next.Components = []lock.Component{w.lock.Components[1]}
	next.Components[0].Files = []lock.File{pin("m2.bin", []byte("new"))}
	next.Features = []lock.Feature{{ID: "all", Components: []string{"model"}}}
	theirs := filepath.Join(w.home, "theirs.bin")
	check(t, os.WriteFile(theirs, weights, 0o644))
	check(t, s.record(ctx, theirs, pin("", weights).SHA256, false))
	s.Close()
	for i, version := range []string{"2.0.0", "3.0.0"} {
		n, err := Open(ctx, Options{Root: filepath.Join(w.home, "root"), Models: filepath.Join(w.home, "models"), Lock: &next, Version: version, Fetcher: w.fetcher})
		check(t, err)
		_, err = n.Clean(ctx, []string{pack}, nil)
		if i == 0 {
			key(t, err, "clean.needed")
			n.Close()
			continue
		}
		check(t, err)
		_, err = n.Clean(ctx, []string{theirs}, nil)
		key(t, err, "clean.needed")
		freed, err := n.Clean(ctx, []string{model}, nil)
		if err != nil || freed != int64(len(weights)) {
			t.Errorf("freed %d, %v", freed, err)
		}
		n.Close()
	}
	for path, want := range map[string]bool{pack: false, model: false, theirs: true} {
		if _, err := os.Stat(path); (err == nil) != want {
			t.Errorf("%s: %v", path, err)
		}
	}
}

func TestUninstalledAppsNeedNothing(t *testing.T) {
	folder := t.TempDir()
	program := filepath.Join(folder, "Tool", "tool.exe")
	if !gone(program) {
		t.Error("an uninstalled program still counts")
	}
	if gone(filepath.Join(folder, "disk", "Apps", "Tool", "tool.exe")) {
		t.Error("a program on a missing disk counts as uninstalled")
	}
}

func keys(f []Finding) (out []string) {
	for _, x := range f {
		out = append(out, x.Key+":"+x.Level)
	}
	return out
}

func TestCheckup(t *testing.T) {
	w := newWorld(t)
	s := w.open("one")
	before := tree(t, w.home)
	f, err := s.Checkup(ctx, "all")
	check(t, err)
	if got := keys(f); !slices.Contains(got, "component.missing:error") || !slices.Contains(got, "source.reachable:ok") {
		t.Errorf("got %v", got)
	}
	if !slices.Equal(tree(t, w.home), before) {
		t.Errorf("a check-up changed something: %v", tree(t, w.home))
	}
	w.server.Close()
	f, err = s.Checkup(ctx, "all")
	check(t, err)
	if got := keys(f); !slices.Contains(got, "source.noneReachable:error") {
		t.Errorf("got %v", got)
	}
}

func TestDiagnosticsLeavePrivateThingsOut(t *testing.T) {
	r := redact(`C:\Users\Zhang San`, "Zhang San", "SAN-PC")
	for in, want := range map[string]string{
		`open C:\Users\Zhang San\Models\a.bin`:       `open ~\Models\a.bin`,
		`{"p":"c:\\Users\\zhang san\\x"}`:            `{"p":"~\\x"}`,
		`C:/Users/Zhang San/x`:                       `~/x`,
		`D:\Users\other\x and /home/other/y`:         `D:\Users\<user>\x and /home/<user>/y`,
		`user zhang san on SAN-PC`:                   `user <user> on <computer>`,
		`Authorization: Bearer abcdefghijkl`:         `Authorization: <key> <key>`,
		`HF_TOKEN=hf_abcdefghijklmnop ok`:            `HF_TOKEN=<key> ok`,
		`"api_key": "abc123", "n": 1`:                `"api_key": "<key>", "n": 1`,
		`https://me:pw@example.com/a?token=xyz&b=1`:  `https://<login>@example.com/a?token=<key>&b=1`,
		`mail someone@example.com`:                   `mail <email>`,
		`token count and secretary stay as they are`: `token count and secretary stay as they are`,
	} {
		if got := r.text(in); got != want {
			t.Errorf("%s\n got %s\nwant %s", in, got, want)
		}
	}
	if got := redact("/home/ab", "ab", "").text("/home/ab/x tab about"); got != "~/x tab about" {
		t.Errorf("got %s", got)
	}

	w := newWorld(t)
	t.Setenv("HOME", w.home)
	t.Setenv("USERPROFILE", w.home)
	s := w.open("one")
	log := filepath.Join(w.home, "app.log")
	check(t, os.WriteFile(log, []byte("old\n"+strings.Repeat("x", maxLog)+"\nfailed in "+filepath.Join(w.home, "y")+"\xff"), 0o644))
	target := filepath.Join(w.home, "out.zip")
	check(t, s.Diagnostics(ctx, target, []string{log, log + "-none"}, "test"))
	z, err := zip.OpenReader(target)
	check(t, err)
	defer z.Close()
	if len(z.File) != 3 {
		t.Errorf("%d files", len(z.File))
	}
	for _, f := range z.File {
		in, err := f.Open()
		check(t, err)
		data, _ := io.ReadAll(in)
		if escaped, _ := json.Marshal(w.home); bytes.Contains(data, []byte(w.home)) || bytes.Contains(data, bytes.Trim(escaped, `"`)) {
			t.Errorf("%s names the home folder", f.Name)
		}
		if f.Name == "report.json" && !json.Valid(data) {
			t.Error("the report is not JSON")
		}
		if strings.HasSuffix(f.Name, "app.log") && (bytes.Contains(data, []byte("old")) || !bytes.Contains(data, []byte("failed in ~"))) {
			t.Error("not the end of the log")
		}
	}
}

func TestCheckRelease(t *testing.T) {
	body, err := os.ReadFile("../../examples/release.json")
	check(t, err)
	asked := 0
	server := httptest.NewServer(http.HandlerFunc(func(res http.ResponseWriter, r *http.Request) {
		asked++
		if r.URL.Path == "/bad" {
			io.WriteString(res, "<html>")
			return
		}
		if r.URL.Path == "/away" { // Another host could answer there with a hash of its own.
			http.Redirect(res, r, "http://example.com/x", http.StatusFound)
			return
		}
		res.Write(body)
	}))
	defer server.Close()
	w := newWorld(t)
	w.lock.App = "rift-frame"
	s := w.open("rift-frame")
	o := ReleaseOptions{URLs: []string{server.URL + "/bad", server.URL + "/good"},
		Channel: "site", Target: "windows-x64-nsis", Current: "0.14.1"}
	check(t, s.SetMirrors(ctx, Mirrors{}))
	r, err := s.CheckRelease(ctx, o)
	check(t, err)
	if r.Update == nil || r.Update.Version != "0.15.0" || r.Update.File == nil || asked != 2 {
		t.Errorf("got %+v after %d requests", r, asked)
	}
	const own, name = "https://slassgear.com/files/rift-frame/", "Rift-Frame-0.15.0-win-x64.exe"
	const github = "https://github.com/SlassGear/rift-frame/releases/download/v0.15.0/" + name
	if want := []string{own + name, githubMirrors[0] + github, githubMirrors[1] + github, github}; !slices.Equal(r.Update.File.URLs, want) {
		t.Errorf("addresses %q", r.Update.File.URLs)
	}
	check(t, s.SetMirrors(ctx, Mirrors{Packs: "https://mirror.example/x"}))
	r, err = s.CheckRelease(ctx, o)
	check(t, err)
	if want := []string{own + name, "https://mirror.example/x/" + name}; !slices.Equal(r.Update.File.URLs, want) {
		t.Errorf("addresses with a mirror %q", r.Update.File.URLs)
	}
	asked = 2

	// A recent answer needs no network, and still fits the version that asks.
	o.MaxAge, o.Current = time.Hour, "0.15.0"
	r, err = s.CheckRelease(ctx, o)
	if err != nil || r.Update != nil || asked != 2 {
		t.Errorf("got %+v, %v after %d requests", r, err, asked)
	}
	// A clock that went back does not keep an answer forever.
	file := filepath.Join(w.home, "root", "releases", "rift-frame-site.json")
	data, _ := os.ReadFile(file)
	var saved lastRelease
	check(t, json.Unmarshal(data, &saved))
	saved.CheckedAt = time.Now().Add(48 * time.Hour)
	data, _ = json.Marshal(saved)
	check(t, os.WriteFile(file, data, 0o644))
	o.URLs = o.URLs[1:]
	if _, err = s.CheckRelease(ctx, o); err != nil || asked != 3 {
		t.Errorf("%v after %d requests", err, asked)
	}

	o.MaxAge = 0
	body = bytes.Replace(body, []byte(`"rift-frame"`), []byte(`"another"`), 1)
	_, err = s.CheckRelease(ctx, o)
	key(t, err, "release.invalid")
	for _, address := range []string{"http://example.com/x", server.URL + "/away"} {
		o.URLs = []string{address}
		_, err = s.CheckRelease(ctx, o)
		key(t, err, "release.unreachable")
	}
	server.Close()
	o.URLs = []string{server.URL}
	_, err = s.CheckRelease(ctx, o)
	key(t, err, "release.unreachable")
}
