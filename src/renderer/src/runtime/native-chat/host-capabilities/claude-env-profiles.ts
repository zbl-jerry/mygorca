import { z } from 'zod'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { selfHosted } from '@/lib/self-hosted'
import { callRuntimeRpcResponse } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const profileSettings = z.object({
  settings: z.object({
    claudeEnvProfileSelection: z.literal(1),
    claudeEnvProfiles: z.array(
      z.object({
        id: z.uuid(),
        name: z.string().trim().min(1),
        enabled: z.boolean(),
        revision: z.number().int().positive().optional(),
        order: z.number()
      })
    )
  })
})

export async function readClaudeEnvProfiles(target: RuntimeClientTarget | null) {
  return (await readClaudeProfileChoices(target))?.profiles ?? []
}

export async function readClaudeProfileChoices(
  target: RuntimeClientTarget | null,
  expectedEnvironmentPairingRevision?: number
) {
  if (!selfHosted || !isPairedWebClientWindow() || target?.kind !== 'environment') {
    return null
  }
  const response = await callRuntimeRpcResponse<unknown>(target, 'settings.get', undefined, {
    timeoutMs: 15000,
    expectedEnvironmentPairingRevision
  }).catch(() => null)
  const parsed = profileSettings.safeParse(response?.result)
  if (!parsed.success || !response) {
    return null
  }
  return {
    runtimeId: response._meta?.runtimeId,
    profiles: parsed.data.settings.claudeEnvProfiles
      .filter((profile) => profile.enabled)
      .sort((a, b) => a.order - b.order)
  }
}
