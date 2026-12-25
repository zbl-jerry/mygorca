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
        return (await send('host.accept', preview.ticket)) as T
      }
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
