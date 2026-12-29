package lock

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

const example = "../../examples/rift-frame.components.json"

type object = map[string]any

func load(t *testing.T) object {
	t.Helper()
	data, err := os.ReadFile(example)
	if err != nil {
		t.Fatal(err)
	}
	var o object
	if err := json.Unmarshal(data, &o); err != nil {
		t.Fatal(err)
	}
	return o
}

func parse(t *testing.T, o object) (*Lock, error) {
	t.Helper()
	data, err := json.Marshal(o)
	if err != nil {
		t.Fatal(err)
	}
	return Parse(data)
}

func component(o object, i int) object {
	all := o["components"].([]any)
	if i < 0 {
		i += len(all)
	}
	return all[i].(object)
}

func item(o object, field string, i int) object { return o[field].([]any)[i].(object) }

func TestExampleSelectsOneVariantPerPlatform(t *testing.T) {
	l, err := Load(example)
	if err != nil {
		t.Fatal(err)
	}
	windows, err := l.Select("h3-comfyui", Windows)
	if err != nil {
		t.Fatal(err)
	}
	linux, err := l.Select("h3-comfyui", Linux)
	if err != nil {
		t.Fatal(err)
	}
	if len(windows) != len(linux) {
		t.Fatalf("%d components on Windows, %d on Linux", len(windows), len(linux))
	}
	for i := range windows {
		if windows[i].ID != linux[i].ID {
			t.Errorf("component %d: %s and %s", i, windows[i].ID, linux[i].ID)
		}
	}
	if windows[0].Size() != 2911820092 {
		t.Errorf("size = %d", windows[0].Size())
	}
	if windows[2].Folder() != linux[2].Folder() {
		t.Error("a shared model has two identities")
	}
	if _, err := l.Select("nope", Linux); err == nil {
		t.Error("unknown feature accepted")
	}
}

// These names are on users' disks. A change here means everybody downloads again.
func TestFolderNamesNeverChange(t *testing.T) {
	l, err := Load(example)
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"comfy-runtime-cu130-c433a45660f4f7cb", "comfy-runtime-cu130-b14053466f84b036", "ffmpeg-lgpl-1ab17c34e407639a", "ffmpeg-lgpl-bd7907352bb7bde1"} {
		if got := l.Components[i].Folder(); got != want {
			t.Errorf("folder %d = %s, want %s", i, got, want)
		}
	}
}

func TestURLs(t *testing.T) {
	f := File{Name: "a.part02"}
	for want, s := range map[string]Source{
		"https://github.com/o/r/releases/download/v1/a.part02":  {Type: "github", Repo: "o/r", Tag: "v1"},
		"https://example.com/x/a.part02":                        {Type: "url", Base: "https://example.com/x/"},
		"https://huggingface.co/o/r/resolve/abc/d/m.pth":        {Type: "huggingface", Repo: "o/r", Revision: "abc", File: "d/m.pth"},
		"https://modelscope.cn/models/o/r/resolve/master/m.pth": {Type: "modelscope", Repo: "o/r", Revision: "master", File: "m.pth"},
	} {
		if got := s.URL(f); got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}

func TestIdentityFollowsContentOnly(t *testing.T) {
	o := load(t)
	digest := func() string {
		l, err := parse(t, o)
		if err != nil {
			t.Fatal(err)
		}
		return l.Components[0].Digest()
	}
	before := digest()
	first := component(o, 0)
	first["version"] = "2"
	first["sources"] = []any{object{"type": "url", "base": "https://example.com/x/"}}
	if digest() != before {
		t.Error("version or source changed the identity")
	}
	item(first, "files", 0)["sha256"] = strings.Repeat("0", 64)
	if digest() == before {
		t.Error("content did not change the identity")
	}
}

func TestMistakes(t *testing.T) {
	cases := []struct {
		name, want string
		change     func(object)
	}{
		{"unknown field", "unknown field sha", func(o object) { component(o, 0)["sha"] = "x" }},
		{"field in other case", "unknown field SHA256", func(o object) { item(component(o, 0), "files", 0)["SHA256"] = "x" }},
		{"missing hash", "missing sha256", func(o object) { delete(item(component(o, 0), "files", 0), "sha256") }},
		{"no size", "positive whole number", func(o object) { item(component(o, 0), "files", 0)["size"] = 1.5 }},
		{"reserved file name", "unsafe path", func(o object) { item(component(o, 0), "files", 0)["name"] = "nul.zip" }},
		{"branch", "revision", func(o object) { item(component(o, -1), "sources", 1)["revision"] = "main" }},
		{"plain http", "https", func(o object) {
			component(o, 0)["sources"] = []any{object{"type": "url", "base": "http://example.com/"}}
		}},
		{"address with query", "https", func(o object) {
			component(o, 0)["sources"] = []any{object{"type": "url", "base": "https://example.com/?a=/"}}
		}},
		{"two variants for one platform", "defined twice", func(o object) { component(o, 0)["platform"] = "any" }},
		{"two models in one place", "two models share", func(o object) { component(o, -1)["path"] = component(o, -2)["path"] }},
		{"undefined component", "undefined component", func(o object) {
			f := item(o, "features", 0)
			f["components"] = append(f["components"].([]any), "nope")
		}},
		{"other schema", "unsupported schema", func(o object) { o["schema_version"] = 2 }},
	}
	for _, path := range []string{"../x", "/x", "a//b", "C:/x", `a\b`, "a/./b", "vae/nul.bin", "vae/x."} {
		cases = append(cases, struct {
			name, want string
			change     func(object)
		}{"path " + path, "unsafe path", func(o object) { component(o, -1)["path"] = path }})
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			o := load(t)
			c.change(o)
			if _, err := parse(t, o); err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("got %v, want %q", err, c.want)
			}
		})
	}
}

func TestRepeatedFieldAndTrailingText(t *testing.T) {
	for _, data := range []string{`{"schema":"a","schema":"b"}`, `{} {}`, `{`, ``} {
		if _, err := Parse([]byte(data)); err == nil {
			t.Errorf("accepted %q", data)
		}
	}
}

func TestFeatureTitles(t *testing.T) {
	o := load(t)
	feature := item(o, "features", 0)
	feature["title"] = object{"zh-CN": "动作", "en": "Motion"}
	l, err := parse(t, o)
	if err != nil || l.Features[0].Title["en"] != "Motion" {
		t.Fatalf("%+v, %v", l, err)
	}
	for _, bad := range []any{"Motion", object{"en": "Motion"}, object{"zh-CN": "", "en": "x"}} {
		feature["title"] = bad
		if _, err := parse(t, o); err == nil {
			t.Errorf("%v was accepted", bad)
		}
	}
}
