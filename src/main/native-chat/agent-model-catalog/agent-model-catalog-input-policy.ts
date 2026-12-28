import { lstat } from 'node:fs/promises'
import { isSelfHostedBuild } from '../../../shared/self-hosted/feature-policy'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { basename } from 'node:path'

const CATALOG_ENV =
  /^(OPENAI|CODEX|ANTHROPIC|CLAUDE|OPENCODE|PI|GROK|XAI|GEMINI|GOOGLE|AWS|AZURE|ANTIGRAVITY|AGY|GOOSE|KIMI|KILO|MIMOCODE)_|_(API_KEY|AUTH_TOKEN|ACCESS_TOKEN|BASE_URL|ENDPOINT)$/i

export function catalogOverlay(env: NodeJS.ProcessEnv = {}) {
  return isSelfHostedBuild() ? catalogEnvironment(env, true) : Object.entries(env).sort()
}

export function catalogEnvironment(
  env: NodeJS.ProcessEnv,
  selfHosted: boolean
): (string | undefined)[][] {
  return Object.keys(env)
    .filter(
      (key) =>
        CATALOG_ENV.test(key) && (!selfHosted || /_(HOME|CONFIG_DIR|MODEL|REGION)$/i.test(key))
    )
    .sort((left, right) => left.localeCompare(right))
    .map((key) => [key, env[key]])
}

// Self-hosted probes only parse model configuration, never hash an account file or .env.
export function canReadCatalogConfig(path: string, requiresContent: boolean): boolean {
  return requiresContent && /^(config\.toml|opencode\.jsonc?)$/i.test(basename(path))
}

// Verify the opened file before reading any bytes; a workspace config may alias a login file.
export async function openCatalogFile(path: string, target: string) {
  if (!isSelfHostedBuild()) {
    return openLocalRegularFile(target)
  }
  const file = await lstat(path)
  if (!file.isFile() || file.nlink !== 1) {
    throw new Error('Linked model configuration is not supported.')
  }
  const opened = await openLocalRegularFile(target)
  if (file.dev !== opened.stats.dev || file.ino !== opened.stats.ino || opened.stats.nlink !== 1) {
    await opened.handle.close()
    throw new Error('Model configuration changed while opening.')
  }
  return opened
}

export async function readProjectModelConfig(path: string): Promise<string> {
  const { handle, stats } = await openCatalogFile(path, path)
  try {
    return (await readLocalFileBounded(handle, 1024 * 1024, stats.size)).toString('utf8')
  } finally {
    await handle.close()
  }
}
