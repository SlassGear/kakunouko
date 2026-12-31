package release

import (
	"cmp"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

type object = map[string]any

func example(t *testing.T) object {
	t.Helper()
	data, err := os.ReadFile("../../examples/release.json")
	if err != nil {
		t.Fatal(err)
	}
	var o object
	if err := json.Unmarshal(data, &o); err != nil {
		t.Fatal(err)
	}
	return o
}

func marshal(t *testing.T, v any) []byte {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func refuse(t *testing.T, o object, want string) {
	t.Helper()
	if _, err := Read(marshal(t, o), "rift-frame", "site"); err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("got %v, want %q", err, want)
	}
}

func TestReads(t *testing.T) {
	data := marshal(t, example(t))
	if r, err := Read(data, "rift-frame", "site"); err != nil || r.Version != "0.15.0" || len(r.Files["windows-x64-nsis"].URLs) != 2 {
		t.Errorf("got %+v, %v", r, err)
	}
	if _, err := Read(data, "another-tool", "site"); err == nil {
		t.Error("read a record of another app")
	}
	if _, err := Read(data, "rift-frame", "steam"); err == nil {
		t.Error("read a record of another channel")
	}
}

func TestRefusesMalformedRecords(t *testing.T) {
	file := func(o object) object { return o["files"].(object)["windows-x64-nsis"].(object) }
	for want, change := range map[string]func(object){
		"invalid file name": func(o object) { file(o)["name"] = "../x.exe" },
		"invalid file size": func(o object) { file(o)["size"] = 0 },
		"invalid sha512":    func(o object) { file(o)["sha512"] = "abc" },
		"unknown target":    func(o object) { o["files"].(object)["windows-x64-zip"] = file(o) },
		"needs zh-CN":       func(o object) { delete(o["notes"].(object), "zh-CN") },
		"invalid notice":    func(o object) { delete(o["notices"].([]any)[0].(object), "until") },
		"invalid version":   func(o object) { o["version"] = "0.15" },
	} {
		o := example(t)
		change(o)
		refuse(t, o, want)
	}
	for _, address := range []any{1, "", "http://example.com/Rift-Frame-0.15.0-win-x64.exe", "file:///Rift-Frame-0.15.0-win-x64.exe", "https://example.com/other.exe"} {
		o := example(t)
		file(o)["urls"] = []any{address}
		refuse(t, o, "invalid file address")
	}
	for want, change := range map[string]func(object){
		"invalid file addresses": func(o object) { delete(file(o), "urls") },
		"invalid previous":       func(o object) { o["previous"] = object{"version": "x", "files": object{}} },
	} {
		o := example(t)
		change(o)
		refuse(t, o, want)
	}
}

func TestPrevious(t *testing.T) {
	o := example(t)
	o["previous"] = object{"version": "0.14.1-preview.2", "files": o["files"]}
	if r, err := Read(marshal(t, o), "rift-frame", "site"); err != nil || r.Previous == nil || r.Previous.Version != "0.14.1-preview.2" || len(r.Previous.Files) != 1 {
		t.Errorf("got %+v, %v", r, err)
	}
}

func TestCompare(t *testing.T) {
	order := []string{"0.4.0-1", "0.4.0-alpha", "0.4.0-preview", "0.4.0-preview.1", "0.4.0-preview.2", "0.4.0-preview.10", "0.4.0-preview.x", "0.4.0", "0.4.1-preview.1", "0.4.1", "0.10.0"}
	for i, a := range order {
		for j, b := range order {
			if n, err := Compare(a, b); err != nil || cmp.Compare(n, 0) != cmp.Compare(i, j) {
				t.Errorf("Compare(%s, %s) = %d, %v", a, b, n, err)
			}
		}
	}
	for _, bad := range []string{"", "1.0", "v1.0.0", "01.0.0", "1.0.0-", "1.0.0-a..b", "1.0.0+x"} {
		if _, err := Compare(bad, "1.0.0"); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestOffersNewerVersionsAndCurrentNotices(t *testing.T) {
	r, err := Read(marshal(t, example(t)), "rift-frame", "site")
	if err != nil {
		t.Fatal(err)
	}
	if u, err := r.Update("0.14.1", "windows-x64-nsis"); err != nil || u == nil || u.File == nil {
		t.Errorf("update = %v, %v", u, err)
	}
	if u, err := r.Update("0.14.1", "linux-x64-appimage"); err != nil || u == nil || u.File != nil {
		t.Errorf("update without a file = %v, %v", u, err)
	}
	for _, current := range []string{"0.15.0", "0.16.0-preview.1"} {
		if u, err := r.Update(current, "windows-x64-nsis"); err != nil || u != nil {
			t.Errorf("offered %v to %s, %v", u, current, err)
		}
	}
	for day, want := range map[string]int{"2027-01-11": 1, "2027-03-01": 0} {
		now, _ := time.Parse(time.DateOnly, day)
		if got := len(r.Current(now)); got != want {
			t.Errorf("%s: %d notices, want %d", day, got, want)
		}
	}
}
