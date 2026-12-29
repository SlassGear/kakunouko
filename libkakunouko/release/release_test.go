package release

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

type object = map[string]any

type pair struct {
	public  ed25519.PublicKey
	private ed25519.PrivateKey
}

func newPair(t *testing.T) pair {
	t.Helper()
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return pair{public, private}
}

func example(t *testing.T) object {
	t.Helper()
	data, err := os.ReadFile("../../examples/release-payload.json")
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

func envelope(t *testing.T, record object, key pair, id string) object {
	payload := marshal(t, record)
	encode := base64.StdEncoding.EncodeToString
	return object{"payload": encode(payload), "signatures": []any{
		object{"key": id, "signature": encode(ed25519.Sign(key.private, payload))}}}
}

func setup(t *testing.T) (main, spare pair, opt Options) {
	main, spare = newPair(t), newPair(t)
	return main, spare, Options{App: "rift-frame", Channel: "site",
		Keys: map[string]ed25519.PublicKey{"main": main.public, "spare": spare.public}}
}

func refuse(t *testing.T, e object, opt Options, want string) {
	t.Helper()
	if _, err := Read(marshal(t, e), opt); err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("got %v, want %q", err, want)
	}
}

func TestAcceptsEitherKey(t *testing.T) {
	main, spare, opt := setup(t)
	for _, e := range []object{envelope(t, example(t), main, "main"), envelope(t, example(t), spare, "spare")} {
		if r, err := Read(marshal(t, e), opt); err != nil || r.Version != "0.15.0" {
			t.Errorf("got %v, %v", r, err)
		}
	}
}

func TestRefusesChangedUnsignedAndForeignRecords(t *testing.T) {
	main, _, opt := setup(t)
	changed := envelope(t, example(t), main, "main")
	other := example(t)
	other["version"] = "9.0.0"
	changed["payload"] = base64.StdEncoding.EncodeToString(marshal(t, other))
	refuse(t, changed, opt, "no valid signature")
	unsigned := envelope(t, example(t), main, "main")
	unsigned["signatures"] = []any{}
	refuse(t, unsigned, opt, "no valid signature")
	refuse(t, envelope(t, example(t), newPair(t), "main"), opt, "no valid signature")
	refuse(t, envelope(t, example(t), main, "unknown"), opt, "no valid signature")
}

func TestRefusesRecordsForSomethingElseOrReplaced(t *testing.T) {
	main, _, opt := setup(t)
	e := envelope(t, example(t), main, "main")
	app, channel, old := opt, opt, opt
	app.App, channel.Channel, old.LastSequence = "another-tool", "steam", 2
	refuse(t, e, app, "another app")
	refuse(t, e, channel, "another channel")
	refuse(t, e, old, "older")
}

func TestRefusesMalformedRecords(t *testing.T) {
	main, _, opt := setup(t)
	file := func(o object) object { return o["files"].(object)["windows-x64-nsis"].(object) }
	for want, change := range map[string]func(object){
		"invalid file name": func(o object) { file(o)["name"] = "../x.exe" },
		"invalid file size": func(o object) { file(o)["size"] = 0 },
		"invalid sha512":    func(o object) { file(o)["sha512"] = "abc" },
		"unknown target":    func(o object) { o["files"].(object)["windows-x64-zip"] = file(o) },
		"needs zh-CN":       func(o object) { delete(o["notes"].(object), "zh-CN") },
		"invalid notice":    func(o object) { delete(o["notices"].([]any)[0].(object), "until") },
		"invalid sequence":  func(o object) { o["sequence"] = 0 },
	} {
		o := example(t)
		change(o)
		refuse(t, envelope(t, o, main, "main"), opt, want)
	}
}

func TestSignAndPrevious(t *testing.T) {
	main, spare, opt := setup(t)
	keys := map[string]ed25519.PrivateKey{"main": main.private, "spare": spare.private}
	o := example(t)
	o["previous"] = object{"version": "0.14.1", "files": o["files"]}
	data, err := Sign(marshal(t, o), keys)
	if err != nil {
		t.Fatal(err)
	}
	if r, err := Read(data, opt); err != nil || r.Previous == nil || r.Previous.Version != "0.14.1" || len(r.Previous.Files) != 1 {
		t.Errorf("got %+v, %v", r, err)
	}
	o["previous"] = object{"version": "x", "files": object{}}
	if _, err := Sign(marshal(t, o), keys); err == nil {
		t.Error("signed a record that no app would accept")
	}
}

func TestOffersNewerVersionsAndCurrentNotices(t *testing.T) {
	main, _, opt := setup(t)
	r, err := Read(marshal(t, envelope(t, example(t), main, "main")), opt)
	if err != nil {
		t.Fatal(err)
	}
	if u, err := r.Update("0.14.1", "windows-x64-nsis"); err != nil || u == nil || u.File == nil {
		t.Errorf("update = %v, %v", u, err)
	}
	if u, err := r.Update("0.14.1", "linux-x64-appimage"); err != nil || u == nil || u.File != nil {
		t.Errorf("update without a file = %v, %v", u, err)
	}
	for _, current := range []string{"0.15.0", "0.16.0"} {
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
	if n, err := Compare("0.10.0", "0.9.9"); err != nil || n <= 0 {
		t.Errorf("Compare = %d, %v", n, err)
	}
}
