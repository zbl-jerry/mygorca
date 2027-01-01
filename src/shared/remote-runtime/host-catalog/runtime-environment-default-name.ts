const DEFAULT_WEB_RUNTIME_NAMES = new Set(['Orca Server', 'Mygorca Server'])

/** Generic labels web pairing stores before the host's own machine name is known. */
export function isDefaultWebRuntimeEnvironmentName(name: string | null | undefined): boolean {
  const trimmed = name?.trim()
  return !!trimmed && DEFAULT_WEB_RUNTIME_NAMES.has(trimmed)
}
