#!/bin/bash
set -euo pipefail
export ORCA_BACKGROUND_LAUNCH=1
[[ $(uname -s) == Darwin && $(uname -m) == arm64 && $# == 2 ]] || {
  echo 'Usage on Apple Silicon: bash verify-local-delta.sh previous.app current.app' >&2
  exit 1
}
old=$(cd "$1" && pwd -P)
new=$(cd "$2" && pwd -P)
source_dir=$(cd "$(dirname "$0")" && pwd -P)
cd "$source_dir/../../../mygo-desktop"
work=$(mktemp -d "${TMPDIR:-/tmp}/mygorca-delta.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
leaf=$(openssl x509 -in "$HOME/.mygorca/macos/release.pem" -outform der | shasum | cut -d ' ' -f 1)
verify_app() {
  /usr/bin/codesign --verify --strict --deep "-R=identifier \"com.mygorca.desktop\" and certificate leaf = H\"$leaf\"" "$1"
}
verify_app "$old"
verify_app "$new"
from=$(plutil -extract CFBundleVersion raw "$old/Contents/Info.plist")
to=$(plutil -extract CFBundleVersion raw "$new/Contents/Info.plist")
module=$(go list -m -f '{{.Dir}}' github.com/egoist/mygo)
test -n "$module"
mkdir -p "$work/internal/update/version"
cp "$module/go.mod" "$module/go.sum" "$source_dir/delta-roundtrip.go" "$work/"
cp "$module/internal/update/"*.go "$work/internal/update/"
cp "$module/internal/update/version/"*.go "$work/internal/update/version/"
cd "$work"
GOWORK=off GOPROXY=off go run ./delta-roundtrip.go "$old" "$new" "$from" "$to" > result.json
for result in patched.app restored.app; do
  verify_app "$result"
  diff -qr "$new" "$result" >&2
done
cat result.json
