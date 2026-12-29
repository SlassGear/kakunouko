package store

import (
	"os/exec"
	"syscall"
)

// hideWindow keeps a console from flashing up in front of the app.
func hideWindow(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
