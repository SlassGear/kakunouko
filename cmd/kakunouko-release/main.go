// Command kakunouko-release is for maintainers: it describes files for component locks
// and release records, and signs the records. It is not shipped with any tool.
package main

import (
	"crypto/ed25519"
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
  kakunouko-release keygen <private-key-file>       make a key and print its public half
  kakunouko-release files <file…>                   sizes and hashes for a component lock
  kakunouko-release installers <target=file…>       the "files" of a release record
  kakunouko-release sign <payload.json> <out.json> <key-id=private-key-file…>

Keep private keys off servers, CI and repositories.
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
	case len(args) == 2 && args[0] == "keygen":
		return keygen(args[1], out)
	case len(args) > 1 && args[0] == "files":
		return describe(args[1:], out)
	case len(args) > 1 && args[0] == "installers":
		return installers(args[1:], out)
	case len(args) > 3 && args[0] == "sign":
		return sign(args[1], args[2], args[3:])
	}
	return errUsage
}

func keygen(path string, out io.Writer) error {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		return err
	}
	// Never over an existing key: apps in the field know its public half.
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(f, base64.StdEncoding.EncodeToString(private.Seed()))
	if err := errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	_, err = fmt.Fprintln(out, base64.StdEncoding.EncodeToString(public))
	return err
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

func sign(in, target string, args []string) error {
	payload, err := os.ReadFile(in)
	if err != nil {
		return err
	}
	keys := map[string]ed25519.PrivateKey{}
	for _, a := range args {
		id, path, ok := strings.Cut(a, "=")
		if !ok {
			return errUsage
		}
		text, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(text)))
		if err != nil || len(seed) != ed25519.SeedSize {
			return fmt.Errorf("%s is not a private key made by keygen", path)
		}
		keys[id] = ed25519.NewKeyFromSeed(seed)
	}
	data, err := release.Sign(payload, keys)
	if err != nil {
		return err
	}
	return os.WriteFile(target, data, 0o644)
}
