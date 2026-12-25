import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { RuntimeClientSettingsController } from './runtime-client-settings'

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

afterEach(() => {
  vi.unstubAllEnvs()
})

it('keeps self-hosted launch secrets private across paired reads, echoes and named edits', async () => {
  const env = { ANTHROPIC_AUTH_TOKEN: 'fixture-secret', CUSTOM_HEADER: 'fixture-secret' }
  let stored: GlobalSettings = {
    ...getDefaultSettings('/home/user'),
    agentPermissionDefault: 'own',
    agentPermissionOverrides: {},
    agentDefaultEnv: {
      claude: env,
      goose: { GOOSE_MODE: 'auto', API_KEY: 'fixture-secret' },
      dsh: {}
    }
  }
  const controller = new RuntimeClientSettingsController({
    getSettings: () => stored,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      stored = { ...stored, ...patch }
      return stored
    },
    runDurableMutation: <T>(mutate: () => { value: T }) => Promise.resolve(mutate().value)
  })
  vi.stubEnv('ORCA_SELF_HOSTED', '0')
  expect(controller.get().agentDefaultEnv?.claude).toEqual(env)
  vi.stubEnv('ORCA_SELF_HOSTED', '1')
  const read = controller.get()
  expect(read.agentDefaultEnv).toEqual({ goose: { GOOSE_MODE: 'auto' }, dsh: {} })
  const reply = await controller.update({
    machineName: 'server',
    agentDefaultEnv: read.agentDefaultEnv
  })
  expect(reply.machineName).toBe('server')
  await expect(
    controller.update({ agentDefaultEnv: { claude: { CUSTOM_HEADER: 'stale' } } })
  ).rejects.toThrow('settings.mutateAgentLaunch')
  const named = await controller.mutateAgentLaunch({
    type: 'environment-set',
    agent: 'claude',
    name: 'REGION',
    value: 'west'
  })
  expect(named.environmentNames.claude).toContain('REGION')
  expect(stored.agentDefaultEnv?.claude).toEqual({ ...env, REGION: 'west' })
  expect(JSON.stringify([read, reply, named, controller.getAgentLaunch()])).not.toContain(
    'fixture-secret'
  )
})
