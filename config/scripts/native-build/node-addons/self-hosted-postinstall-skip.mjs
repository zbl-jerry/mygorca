export function shouldSkipElectronPostinstall(env = process.env) {
  if (env.npm_lifecycle_event !== 'postinstall' || env.ORCA_STRICT_ELECTRON_INSTALL === '1') {
    return false
  }
  return (
    env.ORCA_SELF_HOSTED === '1' ||
    env.ELECTRON_SKIP_BINARY_DOWNLOAD === '1' ||
    env.npm_config_electron_skip_binary_download === '1' ||
    env.npm_config_electron_skip_binary_download === 'true'
  )
}

export function skipElectronPostinstallIfDisabled(env = process.env) {
  if (!shouldSkipElectronPostinstall(env)) {
    return
  }
  console.log(
    '[rebuild] Skipping Electron binary download and Electron ABI rebuild during postinstall ' +
      '(ORCA_SELF_HOSTED=1 or ELECTRON_SKIP_BINARY_DOWNLOAD=1).'
  )
  process.exit(0)
}
