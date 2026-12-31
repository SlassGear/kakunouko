package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestCheckAndInstallers(t *testing.T) {
	var out bytes.Buffer
	if err := run([]string{"check", "../../examples/release.json"}, &out); err != nil {
		t.Error(err)
	}
	if err := run([]string{"check", "../../examples/rift-frame.components.json"}, &out); err == nil {
		t.Error("accepted something that is not a release record")
	}
	if err := run([]string{"installers", "windows-x64-nsis=main.go"}, &out); err != nil || !strings.Contains(out.String(), "sha512") {
		t.Errorf("got %s, %v", out.String(), err)
	}
}
