//go:build linux

package store

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
)

// SMALL_DISK names an empty file system of about 80 MB that this test may fill, see CI.
func TestDiskFillsUp(t *testing.T) {
	disk := os.Getenv("SMALL_DISK")
	if disk == "" {
		t.Skip("SMALL_DISK is not set")
	}
	filler := filepath.Join(disk, "filler")
	fill := func(stage string) func(fetch.Progress) {
		return func(p fetch.Progress) {
			if p.Stage != stage {
				return
			}
			if _, err := os.Stat(filler); err == nil {
				return
			}
			f, err := os.Create(filler)
			check(t, err)
			defer f.Close()
			for block := make([]byte, 4096); err == nil; {
				_, err = f.Write(block)
			}
			if !errors.Is(err, syscall.ENOSPC) {
				t.Errorf("filling: %v", err)
			}
		}
	}
	w := newWorld(t)
	s := w.open("one")
	for _, stage := range []string{"download", "unpack"} {
		place := filepath.Join(disk, stage)
		check(t, s.SetLocation(ctx, Components, place, false, nil))
		err := s.Install(ctx, "all", InstallOptions{Progress: fill(stage)})
		key(t, err, "disk.full")
		if got := states(t, s); got[0] == Ready || got[0] == Damaged {
			t.Errorf("%s: pack is %v", stage, got[0])
		}
		check(t, os.Remove(filler))
		w.install(s, InstallOptions{})
		check(t, os.RemoveAll(place))
	}

	check(t, s.SetLocation(ctx, Components, filepath.Join(w.home, "packs"), false, nil))
	w.install(s, InstallOptions{})
	to := filepath.Join(disk, "moved")
	key(t, s.MoveLocation(ctx, Components, to, MoveOptions{Progress: fill("copy")}), "disk.full")
	w.ready(s)
	check(t, os.Remove(filler))
	check(t, s.MoveLocation(ctx, Components, to, MoveOptions{}))
	w.ready(s)
}
