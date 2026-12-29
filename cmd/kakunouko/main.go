// Command kakunouko manages the components of SlassGear desktop tools.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

var version = "dev"

const usage = `Usage:
  kakunouko lock check [--json] <components.json>
  kakunouko version
`

var errUsage = errors.New("usage")

func main() {
	err := run(os.Args[1:], os.Stdout)
	switch {
	case errors.Is(err, errUsage):
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	case err != nil:
		fmt.Fprintln(os.Stderr, "kakunouko:", err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	switch {
	case len(args) == 1 && args[0] == "version":
		_, err := fmt.Fprintln(out, version)
		return err
	case len(args) > 2 && args[0] == "lock" && args[1] == "check":
		return checkLock(args[2:], out)
	}
	return errUsage
}

func checkLock(args []string, out io.Writer) error {
	flags := flag.NewFlagSet("lock check", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	asJSON := flags.Bool("json", false, "")
	if flags.Parse(args) != nil || flags.NArg() != 1 {
		return errUsage
	}
	l, err := lock.Load(flags.Arg(0))
	if err != nil {
		return err
	}
	type row struct {
		ID       string `json:"id"`
		Platform string `json:"platform"`
		Folder   string `json:"folder,omitempty"`
		Path     string `json:"path,omitempty"`
		Size     int64  `json:"size"`
	}
	var rows []row
	for _, c := range l.Components {
		r := row{ID: c.ID, Platform: c.Platform, Path: c.Path, Size: c.Size()}
		if c.Kind == lock.Pack {
			r.Folder = c.Folder()
		}
		rows = append(rows, r)
	}
	if *asJSON {
		return json.NewEncoder(out).Encode(map[string]any{"app": l.App, "components": rows})
	}
	for _, r := range rows {
		if _, err := fmt.Fprintf(out, "%-12s %14d  %s%s\n", r.Platform, r.Size, r.Folder, r.Path); err != nil {
			return err
		}
	}
	return nil
}
