package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"
)

func TestLockCheck(t *testing.T) {
	var out bytes.Buffer
	if err := run([]string{"lock", "check", "--json", "../../examples/rift-frame.components.json"}, &out); err != nil {
		t.Fatal(err)
	}
	var got struct {
		App        string
		Components []struct{ ID string }
	}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil || got.App != "rift-frame" || len(got.Components) == 0 {
		t.Errorf("got %+v, %v", got, err)
	}
	if err := run([]string{"lock", "check", "../../examples/release-payload.json"}, &out); err == nil {
		t.Error("accepted another file")
	}
	if err := run([]string{"lock"}, &out); !errors.Is(err, errUsage) {
		t.Errorf("got %v", err)
	}
}
