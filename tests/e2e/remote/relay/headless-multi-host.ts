import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
// oxlint-disable-next-line import/no-empty-named-blocks -- brings in preload/api-types global Window.api augmentations
import type {} from '../../../../src/preload/api-types'

export async function checkHostIsolation(
  page: Page,
  first: { id: string; home: string; runtimeId: string },
  second: { id: string; home: string; deviceId: string },
  localId: string
) {
  const connected = await page.evaluate(
    (selector) => window.api.runtimeEnvironments.connect({ selector, timeoutMs: 10000 }),
    second.id
  )
  assert(connected.ok)
  assert.equal(connected.result.pairedDeviceId, second.deviceId)
  const secondId = connected.result.runtimeId
  assert(secondId && secondId !== first.runtimeId && secondId !== localId)

  for (const id of [undefined, first.id, second.id]) {
    for (const query of [
      { method: 'artifacts.list', params: {} },
      { method: 'artifacts.list', params: { apiUrl: 'https://127.0.0.1:1' } },
      { method: 'artifacts.mobileList', params: {} },
      { method: 'skills.share', params: {} },
      { method: 'bots.share.review', params: {} },
      { method: 'bots.create', params: { fromShare: 'fixture' } }
    ]) {
      const reply = await page.evaluate((request) => window.api.runtime.call(request), {
        ...query,
        ...(id ? { executionHost: `runtime:${id}` as const } : {})
      })
      assert(!reply.ok && reply.error.code === 'forbidden', query.method)
    }
  }
  console.log('Cloud sharing refused locally and on both Relay hosts')

  async function folder(host: typeof first, marker: string) {
    const path = join(host.home, 'same-folder')
    mkdirSync(path, { mode: 0o700 })
    async function call<T>(method: string, params: Record<string, unknown>) {
      const reply = await page.evaluate((query) => window.api.runtime.call(query), {
        method,
        params,
        executionHost: `runtime:${host.id}` as const
      })
      if (!reply.ok) {
        console.error('Remote fixture request refused', method, reply.error.code)
        throw new Error('Remote fixture request failed')
      }
      assert.equal(reply._meta.runtimeId, host.runtimeId)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: page.evaluate returns the untyped RPC envelope; the generic caller declares the expected result
      return reply.result as T
    }
    const { repo } = await call<{ repo: { id: string } }>('repo.add', { path, kind: 'folder' })
    const { worktrees } = await call<{ worktrees: { id: string }[] }>('worktree.list', {
      repo: `id:${repo.id}`
    })
    assert.equal(worktrees.length, 1)
    const worktree = `id:${worktrees[0].id}`
    const file = { worktree, relativePath: 'marker.txt' }
    await call('files.write', { ...file, content: marker, expectedExecutionHostId: 'local' })
    const check = async () => {
      const result = await call<{ content: string }>('files.read', file)
      assert.equal(result.content, marker)
      assert.equal(readFileSync(join(path, file.relativePath), 'utf8'), marker)
    }
    await check()
    const preview = await call<{ content: string }>('files.readPreview', file)
    assert.equal(preview.content, marker)
    console.log('Remote folder round trip and file preview passed', marker)
    await call('terminal.create', {
      worktree,
      presentation: 'background',
      command: 'test "$PWD" = "$HOME/same-folder" && cat marker.txt > terminal.txt; exit'
    })
    const output = join(path, 'terminal.txt')
    await expect
      .poll(() => (existsSync(output) ? readFileSync(output, 'utf8') : null), { timeout: 15000 })
      .toBe(marker)
    return check
  }
  const [checkFirst, checkSecond] = await Promise.all([
    folder(first, 'primary'),
    folder({ ...second, runtimeId: secondId }, 'secondary')
  ])
  await Promise.all([checkFirst(), checkSecond()])
  console.log('Same-name folder and background terminal isolation passed')
  return { checkFirst, checkBoth: () => Promise.all([checkFirst(), checkSecond()]) }
}
