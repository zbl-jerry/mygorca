import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export function isOfficialOrcaHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '')
  return (
    host === 'orca.dev' ||
    host.endsWith('.orca.dev') ||
    host === 'onorca.dev' ||
    host.endsWith('.onorca.dev')
  )
}

export function parseFlags(argv: string[]): Map<string, string | true> {
  const out = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) {
      continue
    }
    const eq = token.indexOf('=')
    if (eq > 0) {
      out.set(token.slice(2, eq), token.slice(eq + 1))
      continue
    }
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      out.set(key, next)
      i++
    } else {
      out.set(key, true)
    }
  }
  return out
}

export function requireStringFlag(flags: Map<string, string | true>, key: string): string {
  const value = flags.get(key)
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Missing required flag --${key}`)
  }
  return value.trim()
}

export function optionalStringFlag(
  flags: Map<string, string | true>,
  key: string
): string | undefined {
  const value = flags.get(key)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function xmlEscape(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function validateSafeLine(value: string, label: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid control character in ${label}`)
  }
  return value
}

function escapeSystemdPath(value: string): string {
  return value.replaceAll('%', '%%')
}

function escapeSystemdValue(value: string): string {
  const escaped = value.replaceAll('%', '%%').replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return /[\s"'\\]/.test(value) ? `"${escaped}"` : escaped
}

function escapeSystemdExecArg(value: string): string {
  return escapeSystemdValue(value.replaceAll('$', () => '$$'))
}

export function renderServiceUnit(options: {
  platform: 'systemd' | 'launchd'
  name: string
  installDir: string
  dataDir: string
  cloudUrl: string
  clientId: string
  serverClientId: string
}): { filename: string; defaultDir: string; content: string } {
  const parsedUrl = new URL(options.cloudUrl)
  if (
    parsedUrl.protocol !== 'https:' ||
    parsedUrl.username ||
    parsedUrl.password ||
    isOfficialOrcaHost(parsedUrl.hostname)
  ) {
    throw new Error('cloud-url must be a self-hosted HTTPS origin without credentials')
  }
  const origin = parsedUrl.origin
  const orcadBin = validateSafeLine(join(resolve(options.installDir), 'orcad'), 'install-dir')
  const dataDir = validateSafeLine(resolve(options.dataDir), 'data-dir')
  const name = validateSafeLine(options.name, 'name')
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) {
    throw new Error('Invalid service name')
  }

  if (options.platform === 'systemd') {
    const content = [
      '[Unit]',
      `Description=Mygorca Self-Hosted Headless Host (${name})`,
      'After=network-online.target',
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=simple',
      'UMask=0077',
      `WorkingDirectory=${escapeSystemdPath(dataDir)}`,
      'Environment=ORCA_SELF_HOSTED=1',
      `Environment=${escapeSystemdValue(`ORCA_USER_DATA=${dataDir}`)}`,
      `Environment=${escapeSystemdValue(`ORCA_CLOUD_API_URL=${origin}`)}`,
      `Environment=${escapeSystemdValue(`ORCA_RELAY_URL=${origin}`)}`,
      `Environment=${escapeSystemdValue(`ORCA_CLOUD_CLIENT_ID=${validateSafeLine(options.clientId, 'client-id')}`)}`,
      `Environment=${escapeSystemdValue(`ORCA_CLOUD_SERVER_CLIENT_ID=${validateSafeLine(options.serverClientId, 'server-client-id')}`)}`,
      `ExecStart=${escapeSystemdExecArg(orcadBin)} --bind 127.0.0.1 --port 0 --no-pairing --json`,
      'Restart=on-failure',
      'RestartSec=5',
      '',
      '[Install]',
      'WantedBy=default.target',
      ''
    ].join('\n')
    return {
      filename: `${name}.service`,
      defaultDir: join(homedir(), '.config', 'systemd', 'user'),
      content
    }
  }

  const label = `com.mygorca.${name}`
  const logOut = join(dataDir, 'logs', `${name}.stdout.log`)
  const logErr = join(dataDir, 'logs', `${name}.stderr.log`)
  const content = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${xmlEscape(orcadBin)}</string>`,
    '    <string>--bind</string>',
    '    <string>127.0.0.1</string>',
    '    <string>--port</string>',
    '    <string>0</string>',
    '    <string>--no-pairing</string>',
    '    <string>--json</string>',
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${xmlEscape(dataDir)}</string>`,
    '  <key>Umask</key>',
    '  <integer>63</integer>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>ORCA_SELF_HOSTED</key>',
    '    <string>1</string>',
    '    <key>ORCA_USER_DATA</key>',
    `    <string>${xmlEscape(dataDir)}</string>`,
    '    <key>ORCA_CLOUD_API_URL</key>',
    `    <string>${xmlEscape(origin)}</string>`,
    '    <key>ORCA_RELAY_URL</key>',
    `    <string>${xmlEscape(origin)}</string>`,
    '    <key>ORCA_CLOUD_CLIENT_ID</key>',
    `    <string>${xmlEscape(options.clientId)}</string>`,
    '    <key>ORCA_CLOUD_SERVER_CLIENT_ID</key>',
    `    <string>${xmlEscape(options.serverClientId)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(logOut)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(logErr)}</string>`,
    '</dict>',
    '</plist>',
    ''
  ].join('\n')
  return {
    filename: `${label}.plist`,
    defaultDir: join(homedir(), 'Library', 'LaunchAgents'),
    content
  }
}

export async function runHostInstallService(argv: string[]): Promise<void> {
  const flags = parseFlags(argv)
  if (flags.has('help')) {
    process.stdout.write(
      [
        'Usage: mygorca host install-service --install-dir <dir> --data-dir <dir> --cloud-url <https-url> [options]',
        '',
        'Generate (and optionally write) a hardened systemd user unit or macOS launchd plist for headless orcad.',
        '',
        'Options:',
        '  --platform <systemd|launchd>  Target init system (defaults to current OS)',
        '  --name <name>                 Service name (default: mygorca-host)',
        '  --client-id <id>              Desktop client ID (default: orca-desktop)',
        '  --server-client-id <id>       Server client ID (default: orca-server)',
        '  --write                       Write unit file into user service directory',
        '  --out <path>                  Write unit file to an explicit path',
        ''
      ].join('\n')
    )
    return
  }

  const installDir = requireStringFlag(flags, 'install-dir')
  const dataDir = requireStringFlag(flags, 'data-dir')
  const cloudUrl = requireStringFlag(flags, 'cloud-url')
  const platformFlag = optionalStringFlag(flags, 'platform')
  if (platformFlag && platformFlag !== 'systemd' && platformFlag !== 'launchd') {
    throw new Error(
      `Unsupported --platform value '${platformFlag}'. Expected 'systemd' or 'launchd'.`
    )
  }
  const platform: 'systemd' | 'launchd' =
    platformFlag === 'systemd' || platformFlag === 'launchd'
      ? platformFlag
      : process.platform === 'darwin'
        ? 'launchd'
        : 'systemd'
  const name = optionalStringFlag(flags, 'name') ?? 'mygorca-host'
  const clientId = optionalStringFlag(flags, 'client-id') ?? 'orca-desktop'
  const serverClientId = optionalStringFlag(flags, 'server-client-id') ?? 'orca-server'
  const outPath = optionalStringFlag(flags, 'out')
  const write = flags.has('write') || Boolean(outPath)

  const unit = renderServiceUnit({
    platform,
    name,
    installDir,
    dataDir,
    cloudUrl,
    clientId,
    serverClientId
  })

  if (!write) {
    process.stdout.write(unit.content)
    return
  }

  const targetPath = outPath ? resolve(outPath) : join(unit.defaultDir, unit.filename)
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 })
  if (platform === 'launchd') {
    mkdirSync(join(resolve(dataDir), 'logs'), { recursive: true, mode: 0o700 })
  }
  writeFileSync(targetPath, unit.content, { encoding: 'utf8', mode: 0o600 })
  process.stdout.write(`Wrote ${platform} service file to ${targetPath}\n`)
  if (platform === 'systemd') {
    process.stdout.write(
      `Enable with: systemctl --user daemon-reload && systemctl --user enable --now ${unit.filename}\n`
    )
  } else {
    process.stdout.write(`Load with: launchctl load -w "${targetPath}"\n`)
  }
}
