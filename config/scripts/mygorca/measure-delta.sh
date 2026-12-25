#!/bin/bash
set -euo pipefail
export ORCA_BACKGROUND_LAUNCH=1 ORCA_SELF_HOSTED=1 GOPROXY=off GOWORK=off GOTOOLCHAIN=go1.27.3
[[ $(uname -sm) == 'Darwin arm64' ]]
cd "$(dirname "$0")/../../.."
root=$PWD
work=$(mktemp -d "${TMPDIR:-/tmp}/mygorca-bench.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/tmp"
export TMPDIR="$work/tmp"
rev=f6220874f92a7d104e746fb59abed177bd122d75
file=src/main/orcad/runtime-relay/desktop-credentials.ts
[[ $(git diff --name-only "$rev^" "$rev") == "$file" ]]
mkdir "$work/source" "$work/home"
git archive "$rev^" src config cloud/packages package.json tsconfig.json | tar -xf - -C "$work/source"
ln -s "$root/node_modules" "$work/source/node_modules"
module=$(cd mygo-desktop && go list -m -f '{{.Dir}}' github.com/egoist/mygo)
[[ -n $module ]]
echo "$(basename "$module") $(go version) $(node -v) $(bun -v) $(sw_vers -productVersion)"
mkdir -p "$work/internal/update/version"
cp "$module"/go.{mod,sum} config/scripts/mygorca/delta-roundtrip.go "$work/"
cp "$module"/internal/update/*.go "$work/internal/update/"
cp "$module"/internal/update/version/*.go "$work/internal/update/version/"
(cd "$work" && go build -o roundtrip delta-roundtrip.go)
node config/scripts/mygorca/measure-delta.mjs "$work" "$rev" "$file"
