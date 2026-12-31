// Command kakunouko-release is for maintainers: it describes files for component locks
// and release records. It is not shipped with any tool.
package main

import (
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/SlassGear/kakunouko/libkakunouko/release"
)

const usage = `Usage:
  kakunouko-release files <file…>                   sizes and hashes for a component lock
  kakunouko-release installers <target=file…>       the "files" of a release record, without "urls"
  kakunouko-release check <record.json>             whether apps accept this release record
`

var errUsage = errors.New("usage")

func main() {
	err := run(os.Args[1:], os.Stdout)
	if errors.Is(err, errUsage) {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "kakunouko-release:", err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	switch {
	case len(args) > 1 && args[0] == "files":
		return describe(args[1:], out)
	case len(args) > 1 && args[0] == "installers":
		return installers(args[1:], out)
	case len(args) == 2 && args[0] == "check":
		return check(args[1])
	}
	return errUsage
}

func hashes(path string) (size int64, sum256, sum512 []byte, err error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, nil, nil, err
	}
	defer f.Close()
	a, b := sha256.New(), sha512.New()
	size, err = io.Copy(io.MultiWriter(a, b), f)
	return size, a.Sum(nil), b.Sum(nil), err
}

func print(out io.Writer, v any) error {
	e := json.NewEncoder(out)
	e.SetIndent("", "  ")
	return e.Encode(v)
}

func describe(paths []string, out io.Writer) error {
	type row struct {
		Name   string `json:"name"`
		Size   int64  `json:"size"`
		SHA256 string `json:"sha256"`
	}
	var rows []row
	for _, p := range paths {
		size, sum, _, err := hashes(p)
		if err != nil {
			return err
		}
		rows = append(rows, row{filepath.Base(p), size, hex.EncodeToString(sum)})
	}
	return print(out, rows)
}

func installers(args []string, out io.Writer) error {
	files := map[string]release.File{}
	for _, a := range args {
		target, path, ok := strings.Cut(a, "=")
		if !ok {
			return errUsage
		}
		size, _, sum, err := hashes(path)
		if err != nil {
			return err
		}
		files[target] = release.File{Name: filepath.Base(path), Size: size, SHA512: base64.StdEncoding.EncodeToString(sum)}
	}
	return print(out, files)
}

func check(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var about struct{ App, Channel string }
	if err := json.Unmarshal(data, &about); err != nil {
		return err
	}
	_, err = release.Read(data, about.App, about.Channel)
	return err
}
