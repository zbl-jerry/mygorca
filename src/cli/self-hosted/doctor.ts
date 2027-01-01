import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isSelfHostedBuild } from '#shared/self-hosted/feature-policy'
import { errorMessage } from '#shared/errors/error-message'
import { inspectExternalTools } from './external-tools-sync'

type CheckStatus = 'pass' | 'warn' | 'fail'

type DoctorCheck = {
  id: string
  status: CheckStatus
  summary: string
  detail?: string
}

function isOfficialOrcaHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '')
  return (
    host === 'orca.dev' ||
    host.endsWith('.orca.dev') ||
    host === 'onorca.dev' ||
    host.endsWith('.onorca.dev')
  )
}

function parseFlagValue(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name)
  if (idx !== -1 && idx + 1 < argv.length) {
    return argv[idx + 1]
  }
  const prefix = `${name}=`
  const match = argv.find((arg) => arg.startsWith(prefix))
  return match ? match.slice(prefix.length) : undefined
}

function defaultDataDir(): string {
  if (process.env.ORCA_USER_DATA) {
    return process.env.ORCA_USER_DATA
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Mygorca')
  }
  return join(homedir(), '.mygorca-host')
}

export async function runDoctorCommand(argv: string[]): Promise<void> {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(
      [
        'Usage: mygorca doctor [options]',
        '',
        'Check self-hosted runtime environment, data directory permissions, proxy config, and external tools.',
        '',
        'Options:',
        '  --probe <https-url>   Test HTTPS reachability to a self-hosted endpoint (blocks official Orca domains)',
        '  --json                Output machine-readable JSON',
        ''
      ].join('\n')
    )
    return
  }

  const json = argv.includes('--json')
  const probeUrl = parseFlagValue(argv, '--probe')
  const checks: DoctorCheck[] = []

  const selfHosted = isSelfHostedBuild()
  checks.push({
    id: 'self-hosted-mode',
    status: selfHosted ? 'pass' : 'warn',
    summary: selfHosted
      ? 'Self-hosted policy active'
      : 'ORCA_SELF_HOSTED is not set in current shell',
    detail: `node=${process.version}, platform=${process.platform}-${process.arch}`
  })

  const dataDir = defaultDataDir()
  try {
    const stat = lstatSync(dataDir)
    const mode = stat.mode & 0o777
    const privateOk = stat.isDirectory() && (mode & 0o077) === 0
    checks.push({
      id: 'data-dir',
      status: privateOk ? 'pass' : 'warn',
      summary: privateOk
        ? `Private data directory OK (${mode.toString(8).padStart(4, '0')})`
        : `Data directory permissions too open (${mode.toString(8).padStart(4, '0')}, expected 0700)`,
      detail: dataDir
    })
  } catch {
    checks.push({
      id: 'data-dir',
      status: 'warn',
      summary: 'Data directory does not exist yet',
      detail: dataDir
    })
  }

  for (const [envName, rawUrl] of [
    ['ORCA_CLOUD_API_URL', process.env.ORCA_CLOUD_API_URL],
    ['ORCA_RELAY_URL', process.env.ORCA_RELAY_URL]
  ] as const) {
    if (!rawUrl) {
      continue
    }
    const id = envName === 'ORCA_CLOUD_API_URL' ? 'cloud-origin' : 'relay-origin'
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== 'https:' || isOfficialOrcaHost(parsed.hostname)) {
        checks.push({
          id,
          status: 'fail',
          summary: `${envName} violates self-hosted HTTPS boundary`,
          detail: parsed.origin
        })
      } else {
        checks.push({
          id,
          status: 'pass',
          summary: `${envName} configured (${parsed.origin})`
        })
      }
    } catch {
      checks.push({
        id,
        status: 'fail',
        summary: `Invalid ${envName}`,
        detail: rawUrl
      })
    }
  }

  const proxyVars = [
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'https_proxy',
    'http_proxy',
    'all_proxy',
    'no_proxy'
  ]
  const activeProxyKeys = proxyVars.filter((key) => Boolean(process.env[key]))
  checks.push({
    id: 'proxy-env',
    status: 'pass',
    summary:
      activeProxyKeys.length > 0
        ? `Proxy env vars present: ${activeProxyKeys.join(', ')}`
        : 'No proxy environment overrides (direct or host settings)'
  })

  if (probeUrl) {
    try {
      const parsed = new URL(probeUrl)
      if (
        parsed.protocol !== 'https:' ||
        parsed.username ||
        parsed.password ||
        isOfficialOrcaHost(parsed.hostname)
      ) {
        checks.push({
          id: 'https-probe',
          status: 'fail',
          summary: 'Refused probe target: must be a self-hosted HTTPS URL without credentials'
        })
      } else {
        const started = Date.now()
        const response = await fetch(parsed.origin, {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.timeout(8000)
        })
        checks.push({
          id: 'https-probe',
          status: 'pass',
          summary: `Reachable (${response.status}) in ${Date.now() - started} ms`,
          detail: parsed.origin
        })
      }
    } catch (error) {
      checks.push({
        id: 'https-probe',
        status: 'fail',
        summary: `Probe failed: ${errorMessage(error)}`,
        detail: probeUrl
      })
    }
  }

  const tools = inspectExternalTools()
  if (tools.egoLite.applicable) {
    const egoReady =
      tools.egoLite.appInstalled && tools.egoLite.cliInstalled && tools.egoLite.skillInstalled
    checks.push({
      id: 'ego-lite',
      status: egoReady ? 'pass' : 'warn',
      summary: egoReady
        ? `Ego Lite ready (${tools.egoLite.cliVersion ?? 'cli installed'})`
        : `Ego Lite incomplete (app=${tools.egoLite.appInstalled}, cli=${tools.egoLite.cliInstalled}, skill=${tools.egoLite.skillInstalled})`
    })
  }
  checks.push({
    id: 'cua-driver',
    status: tools.cuaDriver.installed ? 'pass' : 'warn',
    summary: tools.cuaDriver.installed
      ? `Cua Driver installed (${tools.cuaDriver.version ?? 'version unknown'})`
      : 'Cua Driver not found in PATH'
  })

  const unsynced = tools.ruleFiles.filter((file) => !file.upToDate)
  checks.push({
    id: 'external-tools-rules',
    status: unsynced.length === 0 ? 'pass' : 'warn',
    summary:
      unsynced.length === 0
        ? 'CLAUDE.md & AGENTS.md routing rules up to date'
        : `Routing rules need sync: ${unsynced.map((f) => f.name).join(', ')} (run: mygorca external-tools sync)`
  })

  const hasFailure = checks.some((c) => c.status === 'fail')
  if (hasFailure) {
    process.exitCode = 1
  }

  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: !hasFailure, checks }, null, 2)}\n`)
    return
  }

  for (const check of checks) {
    const badge = check.status === 'pass' ? '[OK]  ' : check.status === 'warn' ? '[WARN]' : '[FAIL]'
    process.stdout.write(`${badge} ${check.id}: ${check.summary}\n`)
    if (check.detail) {
      process.stdout.write(`       ${check.detail}\n`)
    }
  }
}
