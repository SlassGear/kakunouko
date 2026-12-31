// Command faketool stands in for an SG tool in the tests of the launcher. It names itself
// in the shared folder like a real one, and it can play its own Windows installer.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var version = "0.0.0" // set by the linker

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func main() {
	self, err := os.Executable()
	check(err)
	if slices.Contains(os.Args, "/S") {
		data, err := os.ReadFile(self)
		check(err)
		if at := slices.IndexFunc(os.Args, func(a string) bool { return strings.HasPrefix(a, "/D=") }); at > 0 {
			// A first installation. NSIS takes the rest of the line, spaces and all.
			folder := strings.TrimPrefix(strings.Join(os.Args[at:], " "), "/D=")
			name := filepath.Base(folder) + ".exe"
			check(os.MkdirAll(folder, 0o755))
			check(os.WriteFile(filepath.Join(folder, name), data, 0o755))
			check(os.WriteFile(filepath.Join(folder, "Uninstall "+name), nil, 0o644))
			return
		}
		to := os.Getenv("FAKE_INSTALL_TO")
		check(os.WriteFile(to, data, 0o755))
		check(exec.Command(to).Start())
		return
	}
	var config struct {
		Kit, Lock, Log string
		Stay           bool // until resources/<program>.quit exists
	}
	beside := filepath.Join(filepath.Dir(self), "resources", filepath.Base(self))
	data, err := os.ReadFile(beside + ".json")
	check(err)
	check(json.Unmarshal(data, &config))

	kit := exec.Command(config.Kit, "serve")
	in, err := kit.StdinPipe()
	check(err)
	out, err := kit.StdoutPipe()
	check(err)
	check(kit.Start())
	check(json.NewEncoder(in).Encode(map[string]any{"id": 1, "method": "hello",
		"params": map[string]any{"protocol": 1, "lock": config.Lock, "version": version, "path": self}}))
	answer, err := bufio.NewReader(out).ReadString('\n')
	check(err)
	check(in.Close())
	check(kit.Wait())

	log, err := os.OpenFile(config.Log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	check(err)
	fmt.Fprintf(log, "%s args=%d appimage=%q %s", version, len(os.Args)-1, os.Getenv("APPIMAGE"), answer)
	check(log.Close())
	for until := time.Now().Add(time.Minute); config.Stay && time.Now().Before(until); time.Sleep(50 * time.Millisecond) {
		if os.Remove(beside+".quit") == nil {
			return
		}
	}
}
