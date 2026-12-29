# Personal release review

Run from the repository root on an Apple Silicon Mac with Node 24.2+, installed workspace dependencies, the pinned MyGo module in the Go cache and Android SDK build tools (`ANDROID_HOME`, `ANDROID_BUILD_TOOLS` defaults to `37.0.0`). Review does not launch the app, upload artifacts, or satisfy Developer ID, notarization or CI gates.

## Bootstrap and build

Follow the [self-hosted build instructions](README.md#构建) first, including the native helpers, web and host builds and persistent local macOS signing identity. Keep that build environment. The example uses `1.4.214.27` as the first update-enabled build and `1.4.214.28` as its target. Older offline builds cannot receive this feed or serve as delta bases. Install a reviewed update-enabled DMG manually once. You may install the newest reviewed target directly, without installing intermediate builds. Keep each original signed app outside the delivery directory.

```sh
umask 077
export ORCA_BACKGROUND_LAUNCH=1 ORCA_SELF_HOSTED=1 ORCAD_OMIT_AGENT_BROWSER=1
export MYGORCA_HOST="$PWD/out/orcad-bun" MYGORCA_WEB="$PWD/out/web"
export MYGORCA_PERSONAL_UPDATE_URL='https://updates.example.org/personal/' # replace with your HTTPS directory
public=$(node config/scripts/mygorca/personal-update-key.mjs) || exit 1
export MYGORCA_PERSONAL_UPDATE_PUBLIC_KEY="$public"
export MYGORCA_PERSONAL_UPDATE_PRIVATE_KEY_FILE="$HOME/.mygorca/macos/personal-update.key"

base="$HOME/.mygorca/bases/1.4.214.27/Mygorca.app"
mkdir -p "$(dirname "$base")"
test ! -e "$base" || exit 1
MYGORCA_VERSION=1.4.214.27 node mygo-desktop/package.mjs --self-signed || exit 1
ditto out/mygorca-macos/Mygorca.app "$base" || exit 1
shasum -a 256 "$base/Contents/MacOS/Mygorca"

export MYGORCA_VERSION=1.4.214.28
node mygo-desktop/package.mjs --self-signed || exit 1
app="$PWD/out/mygorca-macos/Mygorca.app"
MYGORCA_HOST="$app/Contents/Resources/orcad-runtime" node config/scripts/mygorca/package-host.mjs
```

`personal-update-key.mjs` creates the owner-only `~/.mygorca/macos/personal-update.key` once. Rerunning it prints the existing base64 public key without replacing the private key. Back up the private key securely outside the delivery directory. Reuse the same signing identity, feed URL and public key for every base and target.

## Prepare the flat bundle

Use a fresh directory for each target. Copy only the following inputs to its root:

- `out/mygorca-macos/Mygorca-1.4.214.28-arm64.dmg` and the adjacent `.dmg.json` report.
- One APK and its matching report, e.g. `Mygorca-0.0.82-57.apk` and `android-57.json` from the previously reviewed delivery. Use the original report, not a renamed or reconstructed one.
- One `Mygorca-host-<target>-<build>.tar.gz` and adjacent `.tar.gz.sig.json` for each of `darwin-arm64` and `linux-x64-glibc`. Use the packaged signed Mac host above and the Linux host from its own build. [Sign both archives](host.md#安装与升级前验签) for the target version, even when reusing the Linux binary.
- Optional `service-images.json`: an independently recorded deployment array matching the trusted `images` below. Otherwise the inventory explicitly records inheritance from the operator's pins. Neither case queries live services.

Set `bundle` to the absolute path of the prepared directory. Generate the feed directly in the not-yet-existing `feed/` subdirectory. Syntax: `node config/scripts/mygorca/personal-feed.mjs NEW.app OUTPUT_DIR BASE.app [other...]`. Include one to three distinct older, policy-enabled bases.

```sh
node config/scripts/mygorca/personal-feed.mjs "$app" "$bundle/feed" "$base"
```

Keep the signed manifest, binary `.sig`, full archive and all deltas together. Do not mix files from different builds.

## Pin and review

Provision `PINS.json` independently from previously trusted, persistent personal signing identities and reviewed deployment records. Never derive trust from the incoming inventory or disposable CI outputs. Use lowercase SHA-256 hex without colons. `images` is the exact ordered pair of relay-auth and relay records from deployment (`tag`, `manifestDigest`, `configDigest`, `platform`, `localBytes`), not a live service check.

```json
{
  "scope": "persistent-personal",
  "macSha256": "...",
  "androidSha256": "...",
  "hostSpkiSha256": "...",
  "updateUrl": "https://updates.example.org/personal/",
  "updatePublicKey": "base64 Ed25519 public key",
  "deltaBases": {
    "1.4.214.27": {
      "app": "/absolute/path/to/saved/Mygorca.app",
      "executableSha256": "..."
    }
  },
  "images": []
}
```

For each base, pin the absolute path and SHA-256 of `Contents/MacOS/Mygorca` from the saved trusted app, never from the incoming feed. Set `bundle`, `pins` and `review` to the respective local paths. Keep both operator files outside the bundle.

```sh
node config/scripts/mygorca/personal-inventory.mjs "$bundle" "$pins" || exit 1
node config/scripts/mygorca/personal-review.mjs "$bundle" "$pins"
```

The producer creates `inventory.json` exclusively, not an approval. It records a mixed personal build with push disabled and no public release. The first review validates the candidate and prints `candidateSha256` but exits 2 pending operator approval. Any other nonzero status is a failure.

The candidate hash binds the exact inventory and pin files (including whitespace) and the signed feed file hashes. The inventory contains the verified package and sidecar hashes. Review a frozen directory, and distribute only those checked artifacts. Review reconstructs each delta offline and compares the result with the verified DMG app. This is not a live upgrade or rollback.

After reviewing the candidate and existing evidence, create `REVIEW.json` alongside the referenced evidence files. Use their actual filenames and SHA-256 values. The operator attests that each record demonstrates the named behavior, not that these flows ran on this build. Reuse existing approved records without rerunning them. The CLI checks file integrity, not their meaning. Keep the receipt under operator control; it is a local attestation, not a signature.

```json
{
  "candidateSha256": "...",
  "approvedForPersonalUse": true,
  "evidence": {
    "codexInteractiveApproval": { "name": "codex.json", "sha256": "..." },
    "egoLite": { "name": "ego.json", "sha256": "..." },
    "cuaDriver": { "name": "cua.json", "sha256": "..." }
  }
}
```

Run the final review with the receipt. Only exit 0 approves **personal use**.

```sh
node config/scripts/mygorca/personal-review.mjs "$bundle" "$pins" "$review"
```

## Serve only the approved feed

After separate deployment approval, publish **only** the contents of `feed/` at the pinned HTTPS directory. Anyone with access to this route can download the Mac software. Never upload the signing directory, pins, base apps, review files, user data, or the rest of the delivery. Serve the bytes unchanged without authentication redirects. For example, mount an approved directory read-only at `/srv/mygorca-feed` in Caddy and add this route before any catch-all proxy (adjust the path to the pinned URL):

```caddyfile
handle_path /updates/personal/* {
    root * /srv/mygorca-feed
    header Cache-Control "no-store"
    file_server
}
```

Keep immutable, versioned files available during a rollout. Stage archives and deltas first; switch the signed `update-darwin-arm64.json` and `.json.sig` together. Verify served SHA-256 values against the approval output. Never republish a changed app under the same version number. Use **Host → Check for Updates…** on a writable installation. The app asks for confirmation, prefers a matching delta, and can fall back to the signed full archive. Changing the signing identity, key or URL requires another manual installation.
