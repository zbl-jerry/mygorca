import { RuntimeClient } from '../../../../src/cli/runtime/client'
import type { RemoteServerUpdaterSnapshot } from '#shared/remote-runtime/host-catalog/remote-server-update'
import type { Page } from '@playwright/test'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import type { Socket } from 'node:net'
import { createInterface } from 'node:readline'

export async function openControl(control: Socket, secret: string, generation: string) {
  control.setTimeout(60000, () => control.destroy())
  const lines = createInterface({ input: control })[Symbol.asyncIterator]()
  const read = async () => {
    const line = await lines.next()
    assert(!line.done, 'Desktop control closed')
    return JSON.parse(line.value)
  }
  const hello = await read()
  assert(hello.version === 1 && hello.secret === secret && hello.generation === generation)
  let id = 0
  let queue = Promise.resolve()
  // Renderer reads and journey commands share a strictly ordered control stream.
  function request<T = unknown>(op: string, arg = ''): Promise<T> {
    const reply = queue.then(async () => {
      async function send(operation: string, payload: string) {
        control.write(
          `${JSON.stringify({ version: 1, id: ++id, generation, op: operation, arg: payload })}\n`
        )
        const response = await read()
        assert.equal(response.id, id)
        if (!response.ok) {
          throw new Error(`Rejected ${op}`)
        }
        return response.value
      }
      if (
        [
          'cloud.test',
          'cloud.switch',
          'account.start',
          'account.out',
          'relay.forward',
          'relay.stopForward',
          'relay.import',
          'relay.forget',
          'settings.proxy'
        ].includes(op)
      ) {
        const preview = await send('host.preview', JSON.stringify({ op, arg }))
        assert.ok(preview.ticket && preview.detail)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: control replies are untyped JSON; the generic caller declares the expected shape
        return (await send('host.accept', preview.ticket)) as T
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: control replies are untyped JSON; the generic caller declares the expected shape
      return (await send(op, arg)) as T
    })
    queue = reply.then(
      () => {},
      () => {}
    )
    return reply
  }
  assert.equal(await request('host.commit'), true)
  return request
}

export async function checkSelfHostedHost(profile: string) {
  assert.deepEqual(readdirSync(join(profile, 'cli', 'bin')), ['mygorca'])
  const client = new RuntimeClient(profile, 15000, null, null)
  const { result } = await client.call<RemoteServerUpdaterSnapshot>('updater.getStatus')
  assert.equal(result.support.automatic, false)
  assert.equal(result.support.manualOnly, true)
  const manual = { code: 'remote_update_manual_required' }
  await assert.rejects(client.call('updater.check', { targetTag: 'v9.9.9' }), manual)
  await assert.rejects(client.call('updater.download'), manual)
  await assert.rejects(client.call('updater.install', { expectedVersion: '9.9.9' }), manual)
  await assert.rejects(client.call('settings.proxyStatus'), { code: 'invalid_argument' })
  for (const method of ['usage.call', 'browser.tabList', 'computer.capabilities']) {
    await assert.rejects(client.call(method), { code: 'forbidden' }, method)
  }
}

export async function checkProxyControl(
  page: Page,
  request: Awaited<ReturnType<typeof openControl>>
) {
  const settings = await page.evaluate(() =>
    window.api.runtime.call({
      method: 'settings.update',
      params: { hostProxyMode: 'disabled' }
    })
  )
  assert(!settings.ok && settings.error.code === 'invalid_argument')
  assert.equal(await request('settings.proxy', 'disabled'), 'disabled')
  const summary = await page.evaluate(() =>
    window.api.runtime.call({ method: 'settings.proxyStatus', executionHost: 'local' })
  )
  assert(summary.ok && typeof summary.result === 'string')
  assert.match(summary.result, /^Mode: disabled\n/)
  assert.equal(summary.result, await request('settings.proxyStatus'))
  const watch = await request<{ status: string; revision: string; active: boolean }>(
    'settings.proxyStatus',
    'watch'
  )
  assert.equal(watch.status, summary.result)
  assert(watch.revision && typeof watch.active === 'boolean')
  assert.equal(await request('settings.proxy', 'system'), 'system')
}
