export async function maybeRunSelfHostedCliCommand(argv: string[]): Promise<boolean> {
  const cmd = argv[0]
  if (cmd === 'doctor') {
    const { runDoctorCommand } = await import('./doctor.js')
    await runDoctorCommand(argv.slice(1))
    return true
  }
  if (cmd === 'external-tools') {
    const { runExternalToolsCommand } = await import('./external-tools-sync.js')
    await runExternalToolsCommand(argv.slice(1))
    return true
  }
  if (
    cmd === 'host' &&
    (argv[1] === 'upgrade' ||
      argv[1] === 'install-service' ||
      argv[1] === '--help' ||
      argv[1] === '-h' ||
      argv[1] === undefined)
  ) {
    const { runHostCommand } = await import('./host-ops.js')
    await runHostCommand(argv.slice(1))
    return true
  }
  return false
}
