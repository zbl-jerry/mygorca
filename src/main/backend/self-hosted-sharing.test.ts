import { Socket } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { SharingUnavailableOnHostError } from '../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import { createGlobalSettingsFixture } from '../../shared/settings/global-settings-test-fixture'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { ARTIFACT_METHODS } from '../runtime/rpc/methods/artifacts/artifacts'
import { StatsCollector } from '../stats/collector'
import {
  configureSharedCloudServices,
  createSharedOrcaRuntime
} from './shared-runtime-construction'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it.each(['explicit', 'inherited'])(
  'blocks self-hosted sharing tokens for an %s cloud endpoint',
  async (source) => {
    const endpoint = 'https://share.onorca.dev'
    vi.stubEnv('ORCA_SELF_HOSTED', '1')
    vi.stubEnv('ORCA_ARTIFACTS_API_URL', source === 'inherited' ? endpoint : undefined)
    const outbound: string[] = []
    vi.stubGlobal('fetch', async () => {
      outbound.push('fetch')
      throw new Error('Unexpected fetch')
    })
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(() => {
      outbound.push('connect')
      throw new Error('Unexpected socket connection')
    })
    const settings = createGlobalSettingsFixture({
      artifactSharingEnabled: true,
      botsEnabled: true
    })
    const { runtime } = createSharedOrcaRuntime({
      store: partialRuntimeStore({ getSettings: () => settings }),
      stats: new StatsCollector(),
      agentHookServer: new AgentHookServer()
    })
    configureSharedCloudServices(runtime, {
      userDataPath: '/unused',
      isPackaged: true,
      getSettings: () => settings
    })
    const rpc = new RpcDispatcher({ runtime, methods: ARTIFACT_METHODS })
    const params = {
      authToken: 'synthetic-only',
      ...(source === 'explicit' ? { apiUrl: endpoint } : {})
    }
    const reply = await rpc.dispatch({
      id: 'list',
      authToken: 'local-only',
      method: 'artifacts.list',
      params
    })
    expect(reply).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    await expect(async () => runtime.parts.commands.artifacts.list(params)).rejects.toThrow(
      SharingUnavailableOnHostError
    )
    expect(() => runtime.assertAgentSkillSharingAllowed()).toThrow(SharingUnavailableOnHostError)
    await expect(runtime.parts.bots.botShares()).rejects.toThrow()
    expect(outbound).toEqual([])
  }
)
