package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SlassGear/kakunouko/libkakunouko/release"
)

func TestKeySignRead(t *testing.T) {
	dir := t.TempDir()
	key, signed := filepath.Join(dir, "key"), filepath.Join(dir, "out.json")
	var out bytes.Buffer
	if err := run([]string{"keygen", key}, &out); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"keygen", key}, &out); err == nil {
		t.Error("overwrote a key")
	}
	public, err := base64.StdEncoding.DecodeString(strings.TrimSpace(out.String()))
	if err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"sign", "../../examples/release-payload.json", signed, "main=" + key}, &out); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(signed)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := release.Read(data, release.Options{Keys: map[string]ed25519.PublicKey{"main": public}, App: "rift-frame", Channel: "site"}); err != nil {
		t.Error(err)
	}
	if err := run([]string{"sign", "../../examples/rift-frame.components.json", signed, "main=" + key}, &out); err == nil {
		t.Error("signed something that is not a release record")
	}
	out.Reset()
	if err := run([]string{"installers", "windows-x64-nsis=" + key}, &out); err != nil || !strings.Contains(out.String(), "sha512") {
		t.Errorf("got %s, %v", out.String(), err)
	}
}
