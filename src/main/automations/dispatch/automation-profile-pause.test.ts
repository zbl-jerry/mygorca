import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { createOrcadSecretStore } from '../../orcad/credentials/orcad-secret-store'
import * as profiles from '../../claude/claude-env-profiles'
import { createAutomationRunWriter } from '../run-history/run-writer'
import { resolveAutomationRunTarget } from '../ownership/run-target-resolution'
import { launchAutomationTerminalAgent } from '../launch/automation-terminal-launch'
import { launchAutomationChatAgent } from '../launch/automation-chat-agent-launch'
import { requestAutomationDispatch } from './automation-dispatch-request'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationLauncher } from '../launch/automation-launch'

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it.each(['chat', 'terminal'] as const)(
  'persists a pause only for a still-invalid scheduled Claude %s binding',
  async (surface) => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-pause-'))
    const store = createStore()
    store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
    const secrets = createOrcadSecretStore(() => {})
    await secrets.prepare({
      keyDir: testState.dir,
      machineIdentity: () => 'test',
      legacyKeyring: null,
      env: {}
    })
    const file = join(testState.dir, 'private', 'profiles.json')
    const catalog = new profiles.ClaudeEnvProfiles(file, secrets, testState.dir)
    vi.spyOn(profiles, 'hostClaudeProfiles').mockReturnValue(catalog)
    const [profile] = await catalog.edit({
      op: 'create',
      name: 'A',
      token: 'synthetic-only',
      route: { ANTHROPIC_BASE_URL: 'https://fixture.invalid' }
    })
    const runs = createAutomationRunWriter(store, null)
    const resolveTarget = (automation: Parameters<typeof resolveAutomationRunTarget>[1]) =>
      resolveAutomationRunTarget(store, automation)
    const launch = surface === 'chat' ? launchAutomationChatAgent : launchAutomationTerminalAgent
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an invalid binding must refuse before touching the runtime
    const runtime = {} as OrcaRuntimeService
    for (const scenario of ['unreadable', 'rebound', 'edited', 'manual', 'invalid'] as const) {
      const automation = store.createAutomation({
        name: scenario,
        agentId: 'claude',
        enabled: true,
        prompt: 'check',
        projectId: 'r1',
        workspaceMode: 'existing',
        workspaceId: 'r1::wt1',
        rrule: '*/5 * * * *',
        dtstart: Date.now(),
        timezone: 'UTC',
        launchSetupPatch: { surface }
      })
      await catalog.edit({
        op: 'bind',
        target: 'automation',
        targetId: automation.id,
        id: profile.id,
        routeRevision: 1,
        confirm: true
      })
      const saved = readFileSync(file)
      if (scenario === 'unreadable') {
        writeFileSync(file, '{')
      } else {
        await catalog.edit({ op: 'update', id: profile.id, enabled: false })
      }
      const dispatcher: AutomationLauncher = async (request) => {
        try {
          return await launch(runtime, { ...request, runs: [] })
        } finally {
          if (scenario === 'rebound') {
            await catalog.edit({ op: 'update', id: profile.id, enabled: true })
          }
          if (scenario === 'edited') {
            store.updateAutomation(automation.id, { prompt: 'updated' })
          }
        }
      }
      const run = await runs.createRun(
        automation,
        Date.now(),
        scenario === 'manual' ? 'manual' : 'scheduled'
      )
      const failed = await requestAutomationDispatch(
        {
          store,
          runs,
          isActive: () => true,
          launcher: () => dispatcher,
          chatDispatcher: dispatcher,
          botDispatcher: null,
          resolveTarget,
          runPrecheck: async () => null,
          markDispatchResult: runs.updateRun,
          watchRun: () => {}
        },
        automation,
        run,
        resolveTarget(automation)
      )
      expect(failed.status).toBe('dispatch_failed')
      if (scenario === 'invalid') {
        expect(failed.error).toContain('disabled')
      }
      if (scenario === 'unreadable') {
        writeFileSync(file, saved)
      } else {
        await catalog.edit({ op: 'update', id: profile.id, enabled: true })
      }
    }
    await closeTestStores()
    const after = createStore()
      .listAutomations()
      .map(({ name, enabled }) => [name, enabled])
    expect(Object.fromEntries(after)).toEqual({
      unreadable: true,
      rebound: true,
      edited: true,
      manual: true,
      invalid: false
    })
  }
)
