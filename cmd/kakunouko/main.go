// Command kakunouko manages the components of SlassGear desktop tools.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
	"github.com/SlassGear/kakunouko/libkakunouko/protocol"
	"github.com/SlassGear/kakunouko/libkakunouko/store"
)

var version = "dev"

const usage = `Usage:
  kakunouko status [feature…]                    what is installed
  kakunouko install [feature…]                   download what is missing
  kakunouko repair [--replace] [feature…]        check every byte, fetch what is damaged
  kakunouko path <component>
  kakunouko adopt <component> <folder>           use an older install in place
  kakunouko use <model> [file]                   use an existing file, or forget the choice
  kakunouko locations                            where things are kept
  kakunouko locations set [--only] <kind> <folder>
  kakunouko locations move [--own] <kind> <folder>
  kakunouko usage                                what takes space, and for which tools
  kakunouko clean                                remove what no tool needs any more
  kakunouko bundle inspect <folder>
  kakunouko bundle import [--reference] <folder>
  kakunouko bundle create [--platform p] <folder> [feature…]
  kakunouko checkup [feature…]
  kakunouko diagnostics <out.zip> [log…]
  kakunouko mirrors [--models url] [--packs url] [--reset]
  kakunouko lock check <components.json>
  kakunouko serve                                for apps: JSON lines on stdin and stdout
  kakunouko version

Kinds of locations: models, components, updates.
Every command takes --json. Name the tool with --app <id> once it has run on this
computer, or its lock file with --lock <components.json>.
`

var errUsage = errors.New("usage")

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	c := &cli{in: os.Stdin, out: os.Stdout, err: os.Stderr}
	err := c.run(ctx, os.Args[1:])
	switch {
	case err == nil:
	case errors.Is(err, errUsage):
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	case errors.Is(err, context.Canceled):
		fmt.Fprintln(os.Stderr, "kakunouko: stopped; the next run continues")
		os.Exit(130)
	default:
		var e *fault.Error
		if c.json && errors.As(err, &e) {
			json.NewEncoder(os.Stdout).Encode(map[string]any{"error": e})
		}
		fmt.Fprintln(os.Stderr, "kakunouko:", err)
		os.Exit(1)
	}
}

type cli struct {
	in       io.Reader
	out, err io.Writer

	json                      bool
	app, lock                 string
	replace, only, own, reset bool
	reference                 bool
	platform                  string
	mirrors                   store.Mirrors
}

// command names, longest first, and how many arguments each takes (-1: any number).
var commands = []struct {
	words    []string
	min, max int
	run      func(*cli, context.Context, []string) error
}{
	{[]string{"lock", "check"}, 1, 1, (*cli).checkLock},
	{[]string{"locations", "set"}, 2, 2, (*cli).setLocation},
	{[]string{"locations", "move"}, 2, 2, (*cli).moveLocation},
	{[]string{"bundle", "inspect"}, 1, 1, (*cli).inspectBundle},
	{[]string{"bundle", "import"}, 1, 1, (*cli).importBundle},
	{[]string{"bundle", "create"}, 1, -1, (*cli).createBundle},
	{[]string{"usage"}, 0, 0, (*cli).usage},
	{[]string{"clean"}, 0, 0, (*cli).clean},
	{[]string{"checkup"}, 0, -1, (*cli).checkup},
	{[]string{"diagnostics"}, 1, -1, (*cli).diagnostics},
	{[]string{"locations"}, 0, 0, (*cli).locations},
	{[]string{"status"}, 0, -1, (*cli).status},
	{[]string{"install"}, 0, -1, func(c *cli, ctx context.Context, a []string) error { return c.install(ctx, a, false) }},
	{[]string{"repair"}, 0, -1, func(c *cli, ctx context.Context, a []string) error { return c.install(ctx, a, true) }},
	{[]string{"path"}, 1, 1, (*cli).path},
	{[]string{"adopt"}, 2, 2, (*cli).adopt},
	{[]string{"use"}, 1, 2, (*cli).use},
	{[]string{"mirrors"}, 0, 0, (*cli).setMirrors},
	{[]string{"serve"}, 0, 0, func(c *cli, ctx context.Context, _ []string) error {
		return protocol.Serve(ctx, c.in, c.out, version)
	}},
	{[]string{"version"}, 0, 0, func(c *cli, _ context.Context, _ []string) error {
		_, err := fmt.Fprintln(c.out, version)
		return err
	}},
}

func (c *cli) run(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("kakunouko", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.BoolVar(&c.json, "json", false, "")
	flags.StringVar(&c.app, "app", "", "")
	flags.StringVar(&c.lock, "lock", "", "")
	flags.BoolVar(&c.replace, "replace", false, "")
	flags.BoolVar(&c.only, "only", false, "")
	flags.BoolVar(&c.own, "own", false, "")
	flags.BoolVar(&c.reset, "reset", false, "")
	flags.BoolVar(&c.reference, "reference", false, "")
	flags.StringVar(&c.platform, "platform", "", "")
	flags.StringVar(&c.mirrors.Models, "models", "", "")
	flags.StringVar(&c.mirrors.Packs, "packs", "", "")
	// Flags may stand anywhere, as in `locations set models /x --only`.
	var words []string
	for len(args) > 0 {
		if flags.Parse(args) != nil {
			return errUsage
		}
		if args = flags.Args(); len(args) > 0 {
			words, args = append(words, args[0]), args[1:]
		}
	}
next:
	for _, k := range commands {
		if len(words) < len(k.words) {
			continue
		}
		for i, w := range k.words {
			if words[i] != w {
				continue next
			}
		}
		rest := words[len(k.words):]
		if len(rest) < k.min || k.max >= 0 && len(rest) > k.max {
			return errUsage
		}
		return k.run(c, ctx, rest)
	}
	return errUsage
}

func (c *cli) print(value any, text func()) error {
	if c.json {
		return json.NewEncoder(c.out).Encode(value)
	}
	text()
	return nil
}

func (c *cli) load() (*lock.Lock, error) {
	path := c.lock
	if path == "" {
		if c.app == "" {
			return nil, errUsage
		}
		root, err := store.DefaultRoot()
		if err != nil {
			return nil, err
		}
		if path, err = store.AppLock(root, c.app); err != nil {
			return nil, err
		}
	}
	return lock.Load(path)
}

func (c *cli) open(ctx context.Context) (*store.Store, *lock.Lock, error) {
	l, err := c.load()
	if err != nil {
		return nil, nil, err
	}
	s, err := store.Open(ctx, store.Options{Lock: l, Fetcher: fetch.New("kakunouko/" + version)})
	return s, l, err
}

func features(l *lock.Lock, names []string) []string {
	if len(names) == 0 {
		for _, f := range l.Features {
			names = append(names, f.ID)
		}
	}
	return names
}

func (c *cli) status(ctx context.Context, names []string) error {
	s, l, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	all := map[string][]store.Status{}
	names = features(l, names)
	for _, name := range names {
		if all[name], err = s.Status(name); err != nil {
			return err
		}
	}
	return c.print(all, func() {
		for _, name := range names {
			fmt.Fprintln(c.out, name)
			for _, r := range all[name] {
				fmt.Fprintf(c.out, "  %-10s %9s  %s  %s\n", r.State, size(r.Size), r.ID, r.Path)
			}
		}
	})
}

func (c *cli) install(ctx context.Context, names []string, repair bool) error {
	s, l, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	o := store.InstallOptions{Repair: repair, Replace: c.replace, Progress: c.progress}
	for _, name := range features(l, names) {
		if err := s.Install(ctx, name, o); err != nil {
			return err
		}
	}
	return c.status(ctx, names)
}

func (c *cli) progress(p fetch.Progress) {
	if c.json {
		json.NewEncoder(c.out).Encode(map[string]any{"progress": p})
		return
	}
	percent := int64(0)
	if p.BytesTotal > 0 {
		percent = p.BytesDone * 100 / p.BytesTotal
	}
	fmt.Fprintf(c.err, "\r\x1b[K%-8s %3d%%  %s/s  %s  %s", p.Stage, percent, size(p.Rate), p.Component, p.File)
	if p.BytesTotal > 0 && p.BytesDone >= p.BytesTotal {
		fmt.Fprintln(c.err)
	}
}

func (c *cli) path(ctx context.Context, args []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	path, err := s.Path(args[0])
	if err != nil {
		return err
	}
	return c.print(map[string]string{"path": path}, func() { fmt.Fprintln(c.out, path) })
}

func (c *cli) adopt(ctx context.Context, args []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	ok, err := s.Adopt(ctx, args[0], args[1])
	if err != nil {
		return err
	}
	if !ok {
		return fault.New("adopt.other", map[string]any{"folder": args[1]}, "%s does not hold %s", args[1], args[0])
	}
	return c.print(map[string]bool{"adopted": true}, func() { fmt.Fprintln(c.out, "in use where it is") })
}

func (c *cli) use(ctx context.Context, args []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	path := ""
	if len(args) == 2 {
		if path, err = filepath.Abs(args[1]); err != nil {
			return err
		}
	}
	return s.ChooseFile(ctx, args[0], path)
}

func (c *cli) locations(ctx context.Context, _ []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	all, err := s.Locations()
	if err != nil {
		return err
	}
	return c.print(all, func() {
		for _, kind := range []string{store.Models, store.Components, store.Updates} {
			for _, l := range all[kind] {
				state := "not connected"
				if l.Connected {
					state = "free: unknown"
				}
				if l.Free != nil {
					state = "free: " + size(*l.Free)
				}
				fmt.Fprintf(c.out, "%-11s %s  (%s)\n", kind, l.Path, state)
			}
		}
	})
}

func (c *cli) setLocation(ctx context.Context, args []string) error {
	return c.changeLocation(ctx, args, func(s *store.Store, folder string) error {
		return s.SetLocation(ctx, args[0], folder, !c.only, c.progress)
	})
}

func (c *cli) moveLocation(ctx context.Context, args []string) error {
	return c.changeLocation(ctx, args, func(s *store.Store, folder string) error {
		return s.MoveLocation(ctx, args[0], folder, store.MoveOptions{Own: c.own, Progress: c.progress})
	})
}

func (c *cli) changeLocation(ctx context.Context, args []string, change func(*store.Store, string) error) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	folder, err := filepath.Abs(args[1])
	if err != nil {
		return err
	}
	if err := change(s, folder); err != nil {
		return err
	}
	return c.locations(ctx, nil)
}

func (c *cli) usage(ctx context.Context, _ []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	all, err := s.Usage()
	if err != nil {
		return err
	}
	return c.print(all, func() {
		for _, u := range all {
			who := strings.Join(u.Apps, ", ")
			if u.Removable {
				who = "removable"
			}
			fmt.Fprintf(c.out, "%9s  %s  (%s)\n", size(u.Size), u.Path, who)
		}
	})
}

func (c *cli) clean(ctx context.Context, _ []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	all, err := s.Usage()
	if err != nil {
		return err
	}
	var paths []string
	for _, u := range all {
		if u.Removable {
			paths = append(paths, u.Path)
		}
	}
	var freed int64
	if len(paths) > 0 {
		if freed, err = s.Clean(ctx, paths, c.progress); err != nil {
			return err
		}
	}
	return c.print(map[string]any{"removed": paths, "freed": freed}, func() {
		for _, p := range paths {
			fmt.Fprintln(c.out, "removed", p)
		}
		fmt.Fprintln(c.out, "freed", size(freed))
	})
}

func (c *cli) inspectBundle(ctx context.Context, args []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	r, err := s.InspectBundle(args[0])
	if err != nil {
		return err
	}
	return c.print(r, func() {
		for _, i := range r.Items {
			state := "not in the bundle"
			switch {
			case i.Issue != nil:
				state = i.Issue.Detail
			case i.Included:
				state = "included"
			}
			if i.Present {
				state += ", already installed"
			}
			fmt.Fprintf(c.out, "%9s  %s: %s\n", size(i.Size), i.ID, state)
		}
	})
}

func (c *cli) importBundle(ctx context.Context, args []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	if err := s.ImportBundle(ctx, args[0], store.ImportOptions{Reference: c.reference, Progress: c.progress}); err != nil {
		return err
	}
	return c.status(ctx, nil)
}

func (c *cli) createBundle(ctx context.Context, args []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	path, err := s.CreateBundle(ctx, args[0], store.CreateOptions{Features: args[1:], Platform: c.platform, Progress: c.progress})
	if err != nil {
		return err
	}
	return c.print(map[string]string{"path": path}, func() { fmt.Fprintln(c.out, path) })
}

func (c *cli) checkup(ctx context.Context, names []string) error {
	s, l, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	all := map[string][]store.Finding{}
	names = features(l, names)
	for _, name := range names {
		if all[name], err = s.Checkup(ctx, name); err != nil {
			return err
		}
	}
	return c.print(all, func() {
		for _, name := range names {
			fmt.Fprintln(c.out, name)
			for _, f := range all[name] {
				values, _ := json.Marshal(f.Values)
				fmt.Fprintf(c.out, "  %-7s  %s  %s\n", f.Level, f.Key, values)
			}
		}
	})
}

func (c *cli) diagnostics(ctx context.Context, args []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	return s.Diagnostics(ctx, args[0], args[1:], version)
}

func (c *cli) setMirrors(ctx context.Context, _ []string) error {
	s, _, err := c.open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	m, err := s.Mirrors()
	if err != nil {
		return err
	}
	if c.reset || c.mirrors != (store.Mirrors{}) {
		if c.reset {
			m = store.Mirrors{}
		}
		if c.mirrors.Models != "" {
			m.Models = c.mirrors.Models
		}
		if c.mirrors.Packs != "" {
			m.Packs = c.mirrors.Packs
		}
		if err := s.SetMirrors(ctx, m); err != nil {
			return err
		}
		if m, err = s.Mirrors(); err != nil {
			return err
		}
	}
	return c.print(m, func() { fmt.Fprintf(c.out, "models  %s\npacks   %s\n", orBuiltIn(m.Models), orBuiltIn(m.Packs)) })
}

func orBuiltIn(s string) string {
	if s == "" {
		return "built-in order"
	}
	return s
}

func (c *cli) checkLock(_ context.Context, args []string) error {
	l, err := lock.Load(args[0])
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
	for _, k := range l.Components {
		r := row{ID: k.ID, Platform: k.Platform, Path: k.Path, Size: k.Size()}
		if k.Kind == lock.Pack {
			r.Folder = k.Folder()
		}
		rows = append(rows, r)
	}
	return c.print(map[string]any{"app": l.App, "components": rows}, func() {
		for _, r := range rows {
			fmt.Fprintf(c.out, "%-12s %9s  %s%s\n", r.Platform, size(r.Size), r.Folder, r.Path)
		}
	})
}

func size(n int64) string {
	units := []string{"B", "KB", "MB", "GB", "TB"}
	v, i := float64(n), 0
	for v >= 1000 && i < len(units)-1 {
		v, i = v/1000, i+1
	}
	if i == 0 {
		return fmt.Sprintf("%d B", n)
	}
	return fmt.Sprintf("%.1f %s", v, units[i])
}
