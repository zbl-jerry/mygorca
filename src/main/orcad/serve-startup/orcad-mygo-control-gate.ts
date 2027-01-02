import type { OrcadOptions } from './orcad-start-contract'

/** The MyGo desktop drives this loopback orcad over the private Unix control channel. */
export function isMygoDesktopControlHost(
  options: Pick<OrcadOptions, 'bind' | 'json' | 'webClientRoot'>,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (
    env.MYGORCA_CONTROL === '1' &&
    env.ORCA_SELF_HOSTED === '1' &&
    options.bind === '127.0.0.1' &&
    options.json === true &&
    Boolean(options.webClientRoot)
  )
}
