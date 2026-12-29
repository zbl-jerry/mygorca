#!/usr/bin/env node
import './runtime/app-launch/packaged-cli-interpreter'
import { errorMessage } from '#shared/errors/error-message'
import { readOrcaCliVersion } from './cli-version'

// The SSH bridge runs here, but ORCA_CLI_CWD carries the remote caller's directory.
function resolveInvocationCwd(): string {
  const override = process.env.ORCA_CLI_CWD
  return typeof override === 'string' && override.length > 0 ? override : process.cwd()
}

function writeVersionIfRequested(argv: readonly string[]): boolean {
  if (argv.length !== 1 || (argv[0] !== '--version' && argv[0] !== '-v')) {
    return false
  }
  const version = readOrcaCliVersion()
  if (!version) {
    process.stderr.write('Could not determine the CLI version for this build.\n')
    process.exitCode = 1
    return true
  }
  process.stdout.write(`${version}\n`)
  return true
}

async function runEarlyCommand(argv: string[], cwd: string): Promise<boolean> {
  if (argv[0] === 'mcp' && argv[1] === 'stdio-bridge') {
    const { runMcpStdioBridge } = await import('./mcp/mcp-stdio-bridge.js')
    await runMcpStdioBridge(argv.slice(2), cwd)
    return true
  }
  if (argv[0] === 'doctor' || argv[0] === 'external-tools' || argv[0] === 'host') {
    const { maybeRunSelfHostedCliCommand } = await import('./self-hosted/dispatch-self-hosted.js')
    return maybeRunSelfHostedCliCommand(argv)
  }
  return false
}

export async function main(
  argv = process.argv.slice(2),
  cwd = resolveInvocationCwd(),
  configureExecutable?: (commandPath: readonly string[]) => void
): Promise<void> {
  if (writeVersionIfRequested(argv) || (await runEarlyCommand(argv, cwd))) {
    return
  }
  const { runCliMain } = await import('./cli-main.js')
  await runCliMain(argv, cwd, configureExecutable)
}

export async function runCliEntry(argv: string[]): Promise<void> {
  try {
    if (writeVersionIfRequested(argv)) {
      return
    }
    const cwd = resolveInvocationCwd()
    if (await runEarlyCommand(argv, cwd)) {
      return
    }
    const { runCliExecutable } = await import('./cli-main.js')
    await runCliExecutable(argv, cwd)
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`)
    process.exitCode = 1
  }
}

if (require.main === module) {
  void runCliEntry(process.argv.slice(2))
}
