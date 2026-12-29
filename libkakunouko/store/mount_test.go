//go:build linux

package store

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

// Mounts need a namespace of their own, in which this file runs again.
func TestMoveAndMounts(t *testing.T) {
	if os.Getenv("STORE_TEST_MOUNTS") == "" {
		if err := exec.Command("unshare", "-rm", "true").Run(); err != nil {
			t.Skip("no mounts here: ", err)
		}
		c := exec.Command("unshare", "-rm", os.Args[0], "-test.run=^TestMoveAndMounts$", "-test.v")
		c.Env = append(os.Environ(), "STORE_TEST_MOUNTS=1")
		if out, err := c.CombinedOutput(); err != nil {
			t.Errorf("%v\n%s", err, out)
		}
		return
	}
	bind := func(t *testing.T, from, to string) {
		check(t, os.MkdirAll(from, 0o755))
		check(t, os.MkdirAll(to, 0o755))
		check(t, unix.Mount(from, to, "", unix.MS_BIND, ""))
		t.Cleanup(func() { unix.Unmount(to, unix.MNT_DETACH) })
	}
	own := MoveOptions{Own: true}
	t.Run("same or nested folders", func(t *testing.T) {
		m := newMoved(t, Models)
		s := m.opened(t)
		defer s.Close()
		at := func(name string) string { return filepath.Join(m.home, name) }
		bind(t, m.from, at("alias"))
		bind(t, filepath.Join(m.from, "loras"), at("deep"))
		bind(t, m.from, filepath.Join(at("above"), "in"))
		check(t, s.MoveLocation(ctx, Models, at("alias"), own)) // The same.
		m.found(t)
		for _, to := range []string{"alias/new", "deep", "deep/new"} {
			key(t, s.MoveLocation(ctx, Models, at(to), own), "location.nested")
			m.found(t)
		}
		bind(t, filepath.Join(m.from, "sub"), filepath.Join(at("comfy"), "sub"))
		key(t, s.MoveLocation(ctx, Models, at("comfy"), own), "move.linked")
		m.found(t)
		m.to = at("above") // Holds the old folder, under a name that nothing in it has.
		if err := s.MoveLocation(ctx, Models, m.to, own); err != nil {
			t.Log(err)
		}
		m.found(t)
	})
	t.Run("one file", func(t *testing.T) {
		m := newMoved(t, Models)
		s := m.opened(t)
		defer s.Close()
		file := put(t, filepath.Join(m.to, "sub", "m.bin"), "")
		check(t, unix.Mount(filepath.Join(m.from, "sub", "m.bin"), file, "", unix.MS_BIND, ""))
		defer unix.Unmount(file, unix.MNT_DETACH)
		if err := s.MoveLocation(ctx, Models, m.to, own); err != nil {
			t.Log(err)
		}
		unix.Unmount(file, unix.MNT_DETACH)
		if !exists(filepath.Join(m.from, "sub", "m.bin")) {
			t.Error("the only copy is gone")
		}
	})
	t.Run("another disk below the old folder", func(t *testing.T) {
		m := newMoved(t, Models)
		s := m.opened(t)
		defer s.Close()
		below := filepath.Join(m.from, "loras")
		saved := snap(t, below)
		check(t, unix.Mount("tmpfs", below, "tmpfs", 0, ""))
		defer unix.Unmount(below, unix.MNT_DETACH)
		for path, e := range saved {
			if path != below {
				check(t, os.WriteFile(path, []byte(e.data), 0o644))
			}
		}
		check(t, s.MoveLocation(ctx, Models, m.to, own))
		m.found(t)
		if left := tree(t, m.from); len(left) > 0 {
			t.Errorf("left: %v", left)
		}
		for _, name := range []string{"a.bin", "b.bin"} {
			holds(t, filepath.Join(m.to, "loras", name), "a")
		}
	})
	t.Run("going on with a copy on a small disk", func(t *testing.T) {
		m := newMoved(t, Models)
		s := m.opened(t)
		defer s.Close()
		large := random(9, 20<<20)
		check(t, os.WriteFile(filepath.Join(m.from, "large.bin"), large, 0o644))
		check(t, os.MkdirAll(m.to, 0o755))
		check(t, unix.Mount("tmpfs", m.to, "tmpfs", 0, "size=100m"))
		defer unix.Unmount(m.to, unix.MNT_DETACH)
		check(t, os.WriteFile(filepath.Join(m.to, ".moving-large.bin"), large, 0o644))
		check(t, s.MoveLocation(ctx, Models, m.to, own))
		m.found(t)
	})
	t.Run("letter case", func(t *testing.T) {
		m := newMoved(t, Models)
		disk := t.TempDir()
		if err := unix.Mount("tmpfs", disk, "tmpfs", 0, "casefold"); err != nil {
			t.Skip(err)
		}
		defer unix.Unmount(disk, unix.MNT_DETACH)
		folder := filepath.Join(disk, "d")
		check(t, os.Mkdir(folder, 0o755))
		if out, err := exec.Command("chattr", "+F", folder).CombinedOutput(); err != nil {
			t.Skipf("%v %s", err, out)
		}
		s := m.opened(t)
		defer s.Close()
		m.to = filepath.Join(folder, "Models")
		check(t, s.MoveLocation(ctx, Models, m.to, own))
		m.found(t)
		check(t, s.MoveLocation(ctx, Models, filepath.Join(folder, "models"), own)) // The same.
		m.found(t)
		key(t, s.MoveLocation(ctx, Models, filepath.Join(folder, "MODELS", "new"), own), "location.nested")
		m.found(t)
	})
}
