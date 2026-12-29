# Mygorca Desktop Shell (`mygo-desktop/`)

`mygo-desktop/` is the cgo-free macOS `arm64` native shell for **Mygorca**, built with [MyGo](https://github.com/egoist/mygo) (`WKWebView`). It replaces Electron on macOS while keeping the upstream React Web frontend and in-process `orcad` runtime.

## Responsibilities & Security Boundaries

- **Isolated host launch (`host.go`)**:
  - Uses `~/Library/Application Support/Mygorca` (`0700`) and Keychain service `com.mygorca.desktop`.
  - Spawns bundled `Resources/orcad-runtime/orcad --bind 127.0.0.1 --port <port> --web-client-root <Resources/renderer-web> --json` in its own session (`Setsid: true`) with `ORCA_SELF_HOSTED=1`, `UV_THREADPOOL_SIZE>=16`, and default `BUN_OPTIONS=--smol`.
  - Verifies `orca_server_ready` schema, `runtimeId`, `boundEndpoint`, terminal daemon health, build version/hash, and byte-for-byte `/web-index.html` integrity before opening the window.
  - Auto-imports the first-run local runtime pairing fragment; subsequent runs pass `--no-pairing` and reuse the migrated WebCrypto device key.
- **Origin & bridge isolation (`main.go`, `desktop_bridge.go`, `restart.go`)**:
  - Pins `PageOptions.TrustedOrigins` to the exact loopback origin `http://127.0.0.1:<port>`, blocks popups and unexpected navigations, and revokes privileged bridge calls on navigation, render crash, or host exit.
  - Communicates with local `orcad` over a user-private (`0700`/`0600`) Unix domain socket with per-launch random credentials and monotonic request IDs; sensitive mutations require native confirmation.
  - Registers `mygorca://` (`urlSchemes: ["mygorca"]` in `mygo.json`), allowing only `mygorca://open` and rejecting unauthorized deep links.
- **Lifecycle & takeover (`recovery.go`, `restart.go`)**:
  - Single-instance lock, close-to-tray, `Cmd+Q` active-task summary (`Stop and quit` vs `Keep host running`), `SessionEnding` synchronous shutdown, sleep/wake `mygorca-resumed` dispatch, login item (`OpenAtLogin`), and HMAC-SHA256 authenticated shell takeover of a kept background `orcad`.
- **Native desktop bridges**:
  - File/folder/icon/image/audio pickers, allowlisted external editor launch (`code`, `cursor`, `zed`, `devin-desktop`, `antigravity-ide`, fallback `/usr/bin/open -t`), clipboard text/PNG read-write, native notifications & sounds (`desktop_notifications.go`), read-only Ego Lite detection (`external_tools.go`), and **Host → Install 'mygorca' CLI…** (symlinks `~/.local/bin/mygorca` → `~/Library/Application Support/Mygorca/cli/bin/mygorca` without touching any official `orca` CLI).
  - **External voice hotkey (`voice.go`, `voice_config.go`, `voice_darwin.go`)**: Zero-cgo `purego` bindings to `ApplicationServices.framework` (`AXIsProcessTrustedWithOptions`, `CGEvent*`), custom single-modifier or modifier+key shortcuts, `tap` / `double-tap` / `hold` modes, persisted in `<root>/voice-config.json` (`0600`).
- **Signed HTTPS updates & snapshots (`update_transport.go`, `update_snapshot.go`, `manual-start.mjs`)**:
  - Single-origin HTTPS only (redirects disabled, official `orca.dev`/`onorca.dev` rejected), Ed25519 manifest signature check for personal feeds, pre-update SQLite profile snapshot, and post-update verification (`host.verifyUpdate`) before calling `ConfirmStart()`.

## Local Development & Verification

```sh
# Unit tests & vet (zero cgo)
cd mygo-desktop
go test -count=1 ./...
go vet ./...
```

Packaging requires pre-built `MYGORCA_HOST` (`out/orcad-bun` + `orca-socket-owner`) and `MYGORCA_WEB` (`out/web`):

```sh
# Local self-signed .app & DMG (add --init-key once to create ~/.mygorca/macos/)
node mygo-desktop/package.mjs --self-signed

# Developer ID signed & notarized candidate
node mygo-desktop/package.mjs --signed-candidate
```

`ORCA_BACKGROUND_LAUNCH=1` causes `Mygorca` to exit immediately so background tests never steal focus. See [docs/self-hosted/README.md](../docs/self-hosted/README.md) and [docs/self-hosted/personal-release.md](../docs/self-hosted/personal-release.md) for full build, delta update, and release review steps.
