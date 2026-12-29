package store

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

const maxLog = 5 << 20 // the end of each log says what went wrong

// Diagnostics writes a ZIP that the user can read and send to someone. It never leaves
// this computer by itself. Names, home folders, addresses and keys are taken out.
func (s *Store) Diagnostics(ctx context.Context, target string, logs []string, program string) error {
	report := map[string]any{"created_at": time.Now().UTC().Format(time.RFC3339), "kakunouko": program,
		"system": runtime.GOOS + "/" + runtime.GOARCH, "app": s.app.App}
	places, err := s.Locations()
	report["locations"], report["locations_error"] = places, errorText(err)
	usage, err := s.Usage()
	report["usage"], report["usage_error"] = usage, errorText(err)
	checks := map[string]any{}
	for _, f := range s.app.Features {
		found, err := s.Checkup(ctx, f.ID)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			checks[f.ID] = errorText(err)
		} else {
			checks[f.ID] = found
		}
	}
	report["checkup"] = checks

	clean := newRedactor()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	add := func(name, text string) error {
		w, err := z.Create(name)
		if err == nil {
			_, err = io.WriteString(w, text)
		}
		return err
	}
	var data bytes.Buffer
	e := json.NewEncoder(&data)
	e.SetEscapeHTML(false)
	e.SetIndent("", "  ")
	if err := e.Encode(clean.value(report)); err != nil {
		return err
	}
	if err := add("report.json", data.String()); err != nil {
		return err
	}
	for i, path := range logs {
		text, err := tail(path)
		if err != nil {
			text = "cannot read it: " + err.Error()
		}
		if err := add(fmt.Sprintf("logs/%02d-%s", i+1, clean.text(filepath.Base(path))), clean.text(text)); err != nil {
			return err
		}
	}
	if err := z.Close(); err != nil {
		return err
	}
	if err := os.WriteFile(target, buf.Bytes(), 0o600); err != nil {
		return notWritable(filepath.Dir(target), err)
	}
	return nil
}

func tail(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("not a file")
	}
	if info.Size() > maxLog {
		if _, err := f.Seek(-maxLog, io.SeekEnd); err != nil {
			return "", err
		}
	}
	data, err := io.ReadAll(io.LimitReader(f, maxLog))
	return strings.ToValidUTF8(string(data), "\uFFFD"), err
}

type redactor struct {
	rules []rule
}

type rule struct {
	find *regexp.Regexp
	with string
}

func newRedactor() redactor {
	home, _ := os.UserHomeDir()
	host, _ := os.Hostname()
	user := os.Getenv("USER")
	if runtime.GOOS == "windows" {
		user = os.Getenv("USERNAME")
	}
	return redact(home, user, host)
}

func redact(home, user, host string) redactor {
	var r redactor
	add := func(find, with string) { r.rules = append(r.rules, rule{regexp.MustCompile(find), with}) }
	if len(home) > 1 {
		// Logs hold Windows paths with \, with / and, inside JSON, with \\.
		parts := strings.FieldsFunc(home, func(c rune) bool { return c == '/' || c == '\\' })
		for i := range parts {
			parts[i] = regexp.QuoteMeta(parts[i])
		}
		lead := ""
		if strings.HasPrefix(home, "/") {
			lead = "/"
		}
		add(`(?i)`+lead+strings.Join(parts, `[\\/]+`), "~")
	}
	// The home folders of other accounts.
	add(`(?i)([\\/](?:home|users)[\\/]+)[^\\/\s"']+`, "${1}<user>")
	for value, with := range map[string]string{user: "<user>", host: "<computer>"} {
		if len(value) >= 3 {
			add(`(?i)(^|[^\p{L}\p{N}])`+regexp.QuoteMeta(value)+`($|[^\p{L}\p{N}])`, "${1}"+with+"${2}")
		}
	}
	add(`(https?://)[^/\s"'@]+@`, "${1}<login>@")
	add(`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+`, "<email>")
	add(`\b(?:hf_|ghp_|gho_|github_pat_|sk-|ms-|xox[bp]-)[A-Za-z0-9_-]{8,}`, "<key>")
	add(`(?i)(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{8,}`, "${1}<key>")
	add(`(?i)((?:api[_-]?key|access[_-]?key|token|secret|password|passwd|cookie|authorization)["']?\s*[:=]\s*["']?)[^\s"',;&]+`, "${1}<key>")
	return r
}

func (r redactor) text(s string) string {
	for _, x := range r.rules {
		s = x.find.ReplaceAllString(s, x.with)
	}
	return s
}

// value cleans every string inside v.
func (r redactor) value(v any) any {
	data, err := json.Marshal(v)
	if err != nil {
		return err.Error()
	}
	var plain any
	if err := json.Unmarshal(data, &plain); err != nil {
		return err.Error()
	}
	return r.walk(plain)
}

func (r redactor) walk(v any) any {
	switch v := v.(type) {
	case string:
		return r.text(v)
	case []any:
		for i := range v {
			v[i] = r.walk(v[i])
		}
	case map[string]any:
		for k := range v {
			v[k] = r.walk(v[k])
		}
	}
	return v
}
