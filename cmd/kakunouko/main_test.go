package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"strings"
	"testing"
)

const example = "../../examples/rift-frame.components.json"

func call(t *testing.T, args ...string) (string, error) {
	t.Helper()
	var out bytes.Buffer
	c := &cli{in: strings.NewReader(""), out: &out, err: io.Discard}
	err := c.run(context.Background(), args)
	return out.String(), err
}

func TestLockCheck(t *testing.T) {
	out, err := call(t, "lock", "check", example, "--json")
	var got struct {
		App        string
		Components []struct{ ID string }
	}
	if err != nil || json.Unmarshal([]byte(out), &got) != nil || got.App != "rift-frame" || len(got.Components) == 0 {
		t.Errorf("got %q, %v", out, err)
	}
	if _, err := call(t, "lock", "check", "../../examples/release-payload.json"); err == nil {
		t.Error("accepted another file")
	}
}

func TestUsage(t *testing.T) {
	for _, args := range [][]string{{}, {"lock"}, {"nope"}, {"path"}, {"status", "--nope"}, {"status"}} {
		if _, err := call(t, args...); !errors.Is(err, errUsage) {
			t.Errorf("%q: got %v", args, err)
		}
	}
}

func TestLocationsAndMirrors(t *testing.T) {
	home := t.TempDir()
	t.Setenv("SLASSGEAR_HOME", filepath.Join(home, "root"))
	models := filepath.Join(home, "big disk", "models")
	if out, err := call(t, "--lock", example, "locations", "set", "models", models, "--only"); err != nil || !strings.Contains(out, models) {
		t.Fatalf("got %q, %v", out, err)
	}
	out, err := call(t, "status", "--lock", example)
	if err != nil || !strings.Contains(out, "missing") {
		t.Errorf("got %q, %v", out, err)
	}
	for _, args := range [][]string{{"usage"}, {"clean"}, {"usage", "--json"}, {"locations"}} {
		if _, err := call(t, append(args, "--lock", example)...); err != nil {
			t.Errorf("%q: %v", args, err)
		}
	}
	if out, err := call(t, "--lock", example, "mirrors", "--packs", "https://example.com/x"); err != nil || !strings.Contains(out, "https://example.com/x/") {
		t.Errorf("got %q, %v", out, err)
	}
	if _, err := call(t, "--lock", example, "mirrors", "--packs", "http://example.com/x"); err == nil {
		t.Error("accepted an address without https")
	}
}
