# Self-hosted Mygorca Relay with Docker Compose

An example that runs the relay, the sign-in service ([`relay-auth`](../apps/relay-auth/README.md)) and [Caddy](https://caddyserver.com) on one machine. Caddy gets a Let's Encrypt certificate and serves these routes on one HTTPS origin:

- `/v1/server-sign-in/*`, `/v1/desktop/auth/*`, `/.well-known/jwks.json` and `/healthz` go to `relay-auth`.
- `/v1/admin` and `/v1/admin/*` return 404. The relay's admin API is for the hosted deployment.
- `/v1/host/challenge`, `/v1/host/session`, `/v1/devices`, `/v1/devices/*`, `/v1/send` and `/v1/push/health` go to the optional `push` service.
- Everything else, including WebSockets, goes to the relay.

The relay runs in `combined` mode (director and cell in one process) with SQLite. Phone traffic is end-to-end encrypted between phone and desktop, so the relay only forwards opaque frames.

## Run it

Pick a host with a good route to both the desktop and the phone's carrier. A nearby region is a starting point. Check the route from the actual networks you plan to use before choosing a region. Point a DNS name at the host and open TCP ports 80 and 443. Publish an AAAA record only if the host can serve HTTPS over IPv6. Use a DNS-only record when you want both clients to connect directly to your host.

```sh
cd cloud/self-hosted
cp .env.example .env   # Fill in the domain, email and two independently generated secrets.
chmod 600 .env
docker compose up -d --build --wait
```

Check both services over the same public origin. `/healthz` checks the sign-in service. `/ready` checks the relay and reports `degraded` if it is serving with a dependency problem.

```sh
curl -fsS https://orca.example.com/healthz
curl -fsS https://orca.example.com/ready
```

In a desktop build with self-hosted relay support, open **Settings → Mobile → Pair a phone** and select **Your own relay**. Enter these values.

| Setting            | Value                      |
| ------------------ | -------------------------- |
| Auth server URL    | `https://orca.example.com` |
| Client ID          | `orca-desktop`             |
| Relay director URL | `https://orca.example.com` |

Press **Test connection**, then **Use this server**, and sign in with the admin secret from `.env`. Generate a fresh pairing QR code and scan it with the installed Mygorca phone app. The QR code carries the new relay address. Switching servers clears existing relay phone pairings, so pair those phones again. LAN pairings are kept. To use a separate desktop profile for this relay, create a local profile first and sign in from that profile.

Upgrading a desktop with an older saved sign-in can require one fresh sign-in. Older session files do not identify the server that issued their credentials. Local profiles and workspaces are preserved. For shell-based overrides, set `ORCA_CLOUD_API_URL`, `ORCA_CLOUD_CLIENT_ID`, and `ORCA_RELAY_URL` together.

## Check cellular connectivity

1. Open `https://orca.example.com/ready` on the phone with Wi-Fi off to confirm its carrier can reach the relay and trusts the certificate.
2. With Wi-Fi still off, open the newly paired host in Mygorca. Check that the app loads the workspace, then type in a terminal and check how quickly output returns. Repeat after a Wi-Fi-to-cellular transition and after bringing the app back from the background. Record failed attempts and time to usable input alongside the initial connection time.
3. For a region comparison, run the following from the desktop network and from a laptop tethered to the phone. Leave Wi-Fi disconnected on the tethered laptop. Compare several samples from each network at similar times. This measures HTTP connection setup, so use the terminal test for WebSocket and end-to-end responsiveness.

   ```sh
   curl -fsS -o /dev/null --connect-timeout 5 --max-time 10 \
     -w 'DNS %{time_namelookup}s TCP %{time_connect}s TLS %{time_appconnect}s total %{time_total}s\n' \
     https://orca.example.com/ready
   ```

If `/ready` passes but the phone cannot pair or reconnect, check `docker compose logs --since 10m proxy relay relay-auth`. Share timestamps and error codes, and keep pairing QR codes, relay tokens and `.env` private.

## Sign in with your identity provider

By default one administrator signs in with `ORCA_AUTH_ADMIN_SECRET`. To use an OIDC provider (Zitadel, Keycloak, Authentik and so on), uncomment the `ORCA_AUTH_UPSTREAM_*` lines in `compose.yaml` and follow [Upstream OIDC](../apps/relay-auth/README.md#upstream-oidc-zitadel). The provider runs separately; it is not part of this example.

## Data and upgrades

State lives in named volumes. `auth-data` holds the sign-in database and the token signing key. `relay-data` holds the relay's SQLite database. `caddy-data` holds certificates. Back up `auth-data`, `relay-data` and `.env`. The auth database keeps the desktop profile identity stable across sign-ins. Losing it or the relay database can require pairing phones again. Losing the signing key invalidates active relay tokens. To upgrade, pull the repository and run `docker compose up -d --build --wait` again. Schedule a brief interruption while Compose replaces the services. `docker compose down` keeps the named volumes. Removing them deletes the persisted state.

## Headless sign-in

Use a trusted HTTPS certificate. Check `/healthz`, `/.well-known/jwks.json`, `/ready` and `/v1/desktop/auth/clients/orca-server`. Set the following in the **host service** environment, then restart that service and run `orca auth login` followed by `orca auth status`.

```sh
ORCA_CLOUD_API_URL=https://orca.example.com
ORCA_RELAY_URL=https://orca.example.com
ORCA_CLOUD_CLIENT_ID=orca-desktop
ORCA_CLOUD_SERVER_CLIENT_ID=orca-server
```

Keep the desktop and server IDs distinct and aligned with `ORCA_AUTH_CLIENT_ID` and `ORCA_AUTH_SERVER_CLIENT_ID` in Compose. See [approval and OIDC setup](../apps/relay-auth/README.md). Check the machine, account and code before approving. Do not share the URL, codes or logs with request bodies.

For backups, stop writers during maintenance. Include the Caddy configuration and volumes, optional push data and Firebase credentials, signing material, image digests and environment files. Encrypt backups and rehearse restores with production traffic and push disabled. Reconcile revocations before restoring access.

## Optional: Self-hosted push gateway (Android FCM)

Use both Compose files and the `push` profile for every operation when you build your own Android app against your own Firebase project:

1. Place your Firebase Admin SDK service account JSON at `cloud/self-hosted/.secrets/firebase-service-account.json` (git-ignored).
2. Set `ORCA_PUSH_FCM_PROJECT_ID=<your-firebase-project-id>` in `.env`.
3. Run `docker compose -f compose.yaml -f compose.push.yaml --profile push up -d --build --wait` and verify `curl -fsS https://orca.example.com/v1/push/health`.
4. In Desktop **Settings → Mobile → Pair a phone → Your own relay**, set **Push gateway URL (optional)** to `https://orca.example.com` (or your dedicated `https://push.example.com` if you added a site block under `caddy.d/`).
5. Build the Mygorca Android APK with your matching `google-services.json` via `bash mobile/scripts/build-mygorca-apk.sh --with-fcm /path/to/google-services.json` (or `ORCA_ANDROID_GOOGLE_SERVICES_FILE=/path/to/google-services.json`).

## Trying it without a public name

Set `ORCA_TLS=internal`, a domain with a port such as `ORCA_DOMAIN=localhost:8443`, and `ORCA_HTTPS_PORT=8443` (see `.env.example`). Caddy then uses its own certificate authority. Phones and packaged desktop builds don't trust it, so this mode is only for checking the services; real use needs a publicly trusted certificate.
