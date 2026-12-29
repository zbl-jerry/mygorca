import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE
} from './credentials/native-credential-slot'
import { isSelfHostedBuild } from '#shared/self-hosted/feature-policy'

export function assertAntigravityAccountAccess(): void {
  if (isSelfHostedBuild()) {
    throw new Error('Antigravity account access is disabled in self-hosted mode.')
  }
}

// Never reuse a copied login from a prior build or remove the user's original credentials.
export async function assertIsolatedAgySlot(
  slotDir: string,
  clearOverride: boolean
): Promise<void> {
  if (!isSelfHostedBuild()) {
    return
  }
  const names = await readdir(slotDir)
  if (
    names.includes(ANTIGRAVITY_LEGACY_TOKEN_FILE) ||
    names.includes(ANTIGRAVITY_UNIFIED_TOKEN_FILE) ||
    names.includes('mcp_oauth_tokens.json') ||
    names.includes('settings.json') ||
    (clearOverride &&
      (await lstat(join(slotDir, 'cache', 'acp-auth-state.json')).catch((error: unknown) => {
        if (!isDefinitiveAbsence(error)) {
          throw error
        }
        return null
      })))
  ) {
    throw new Error(
      'This Antigravity chat may contain stored credentials. Start a new chat or use agy directly.'
    )
  }
}
