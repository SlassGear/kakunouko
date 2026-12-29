#!/usr/bin/env bash
# Builds the clients for a release into out/: pack.sh <version>
set -euo pipefail
cd "$(dirname "$0")/.."
version=$1
rm -rf out
mkdir out
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

client() { # The version comes from the tag, so nothing in the repository has to change.
  cp -r "libkakunouko/$1" "$work/$1"
  (cd "$work/$1" && npm ci --no-audit --no-fund && npm run build)
  # Installing the packed client needs nothing of what built it.
  node -e '
    const fs = require("fs"), [file, version] = process.argv.slice(1), p = JSON.parse(fs.readFileSync(file));
    delete p.private; delete p.scripts; delete p.devDependencies;
    fs.writeFileSync(file, JSON.stringify({ ...p, version }, null, 2));' "$work/$1/package.json" "$version"
  cp LICENSE "$work/$1/"
  npm pack "$work/$1" --pack-destination out
}
rm -rf libkakunouko/{electron,react}/dist
client electron > "$work/electron.log" 2>&1 & electron=$!
client react > "$work/react.log" 2>&1 & react=$!
wait $electron || { cat "$work/electron.log"; exit 1; }
wait $react || { cat "$work/react.log"; exit 1; }

cp -r libkakunouko/python "$work/python"
cp LICENSE "$work/python/"
sed -i "s/^version = .*/version = \"$version\"/" "$work/python/pyproject.toml"
python3 -m pip wheel --quiet --no-deps --wheel-dir out "$work/python"

{
  echo "kakunouko contains these packages."
  printf '\n----\n\nGo %s\n\n' "$(go env GOVERSION)"
  cat "$(go env GOROOT)/LICENSE"
  go list -m -f '{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}' all | while read -r name release folder; do
    [ -z "$name" ] || { printf '\n----\n\n%s %s\n\n' "$name" "$release"; cat "$folder/LICENSE"; }
  done
} > out/THIRD_PARTY.txt
ls -l out
