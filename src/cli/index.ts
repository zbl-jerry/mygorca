#!/usr/bin/env node
import './runtime/app-launch/packaged-cli-interpreter'

// The SSH bridge runs here, but ORCA_CLI_CWD carries the remote caller's directory.
function resolveInvocationCwd(): string {
  const override = process.env.ORCA_CLI_CWD
  return typeof override === 'string' && override.length > 0 ? override : process.cwd()
}

export async function main(
  argv = process.argv.slice(2),
  cwd = resolveInvocationCwd(),
  configureExecutable?: (commandPath: readonly string[]) => void
): Promise<void> {
  if (argv[0] === 'mcp' && argv[1] === 'stdio-bridge') {
    const { runMcpStdioBridge } = await import('./mcp/mcp-stdio-bridge.js')
    await runMcpStdioBridge(argv.slice(2), cwd)
    return
  }
  const { maybeRunSelfHostedCliCommand } = await import('./self-hosted/dispatch-self-hosted.js')
  if (await maybeRunSelfHostedCliCommand(argv)) {
    return
  }
  const { runCliMain } = await import('./cli-main.js')
  await runCliMain(argv, cwd, configureExecutable)
}

if (require.main === module) {
  const argv = process.argv.slice(2)
  const cwd = resolveInvocationCwd()
  if (
    (argv[0] === 'mcp' && argv[1] === 'stdio-bridge') ||
    argv[0] === 'doctor' ||
    argv[0] === 'external-tools' ||
    (argv[0] === 'host' &&
      (argv[1] === 'upgrade' ||
        argv[1] === 'install-service' ||
        argv[1] === '--help' ||
        argv[1] === '-h' ||
        argv[1] === undefined))
  ) {
    void main(argv, cwd).catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
  } else {
    void import('./cli-main.js').then(({ runCliExecutable }) => runCliExecutable(argv, cwd))
  }
}
