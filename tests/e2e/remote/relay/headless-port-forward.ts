import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import { createConnection } from 'node:net'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { WebSocket, WebSocketServer } from 'ws'

async function assertListenerClosed(localPort: number) {
  // A pooled HTTP connection can reset instead of reporting the listener's refusal.
  const probe = createConnection(localPort, '127.0.0.1')
  try {
    await assert.rejects(once(probe, 'connect', { signal: AbortSignal.timeout(2000) }), {
      code: 'ECONNREFUSED'
    })
  } finally {
    probe.destroy()
  }
}

function previewServer(marker: string) {
  const server = createHttpServer((_req, res) => res.end(marker))
  const ws = new WebSocketServer({ server })
  ws.on('connection', (peer) => {
    peer.on('message', (data) => peer.send(`${marker}:${data.toString()}`))
  })
  return {
    server,
    close() {
      for (const peer of ws.clients) {
        peer.terminate()
      }
      ws.close()
      server.closeAllConnections()
      server.close()
    }
  }
}

export async function checkConcurrentForwards(
  request: <T>(op: string, arg?: string) => Promise<T>,
  primaryId: string,
  secondaryId: string,
  remoteServerPort: number,
  revokeSecondary: () => Promise<void>
) {
  const primary = previewServer('primary')
  const secondary = previewServer('secondary')
  const clients: WebSocket[] = []
  try {
    primary.server.listen(0, '127.0.0.1')
    await once(primary.server, 'listening')
    const address = primary.server.address()
    assert(address && typeof address !== 'string')
    const remotePort = address.port
    secondary.server.listen({ host: '::1', port: remotePort, ipv6Only: true })
    await once(secondary.server, 'listening')

    async function forward(environmentId: string, remoteHost: string, marker: string) {
      const entry = await request<{ id: string; connectionId: string; localPort: number }>(
        'relay.forward',
        JSON.stringify({ environmentId, remoteHost, remotePort })
      )
      assert.equal(entry.connectionId, environmentId)
      const endpoint = `127.0.0.1:${entry.localPort}`
      let socket = new WebSocket(`ws://${endpoint}`)
      clients.push(socket)
      await once(socket, 'open', { signal: AbortSignal.timeout(10000) })
      async function check(payload: string) {
        const response = await fetch(`http://${endpoint}`, {
          signal: AbortSignal.timeout(8000),
          headers: { connection: 'close' }
        })
        assert.equal(await response.text(), marker)
        assert.equal(socket.readyState, WebSocket.OPEN)
        const echo = once(socket, 'message', { signal: AbortSignal.timeout(8000) })
        socket.send(payload)
        assert.equal((await echo)[0].toString(), `${marker}:${payload}`)
      }
      async function reconnect() {
        socket = new WebSocket(`ws://${endpoint}`)
        clients.push(socket)
        await once(socket, 'open', { signal: AbortSignal.timeout(10000) })
      }
      return { entry, socket, check, reconnect }
    }
    await assert.rejects(
      request(
        'relay.forward',
        JSON.stringify({ environmentId: primaryId, remotePort, remoteHost: '192.0.2.1' })
      ),
      /Rejected relay.forward/
    )
    // The remote runtime validates its listener when the first stream dials the target.
    const control = await request<{ id: string; localPort: number }>(
      'relay.forward',
      JSON.stringify({ environmentId: primaryId, remotePort: remoteServerPort })
    )
    try {
      await assert.rejects(
        fetch(`http://127.0.0.1:${control.localPort}/`, { signal: AbortSignal.timeout(8000) }),
        (e: unknown) =>
          e instanceof TypeError &&
          e.cause instanceof Error &&
          'code' in e.cause &&
          ['ECONNRESET', 'UND_ERR_SOCKET'].includes(String(e.cause.code))
      )
    } finally {
      assert.equal(await request('relay.stopForward', control.id), true)
    }
    const first = await forward(primaryId, '127.0.0.1', 'primary')
    const second = await forward(secondaryId, '::1', 'secondary')
    assert.notEqual(first.entry.localPort, second.entry.localPort)
    await Promise.all([first.check('reload-a'), second.check('reload-b')])
    await Promise.all([
      once(first.socket, 'close', { signal: AbortSignal.timeout(10000) }),
      request('relay.suspend', primaryId)
    ])
    await assertListenerClosed(first.entry.localPort)
    assert.deepEqual(await request('relay.forwards'), [second.entry])
    await second.check('during-suspension')
    await request('relay.resume', primaryId)
    const deadline = Date.now() + 15000
    // ast-grep-ignore: test-no-polling-loop -- polls relay.forwards until the resumed forward is registered
    while (
      !(await request<{ id: string }[]>('relay.forwards')).some(({ id }) => id === first.entry.id)
    ) {
      assert(Date.now() < deadline, 'Suspended forward did not resume')
      // ast-grep-ignore: test-no-real-time-wait -- 100ms poll interval while the relay resumes
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await first.reconnect()
    await first.check('after-resume')
    await Promise.all([
      once(second.socket, 'close', { signal: AbortSignal.timeout(30000) }),
      revokeSecondary()
    ])
    await assertListenerClosed(second.entry.localPort)
    assert.deepEqual(await request('relay.forwards'), [first.entry])
    await first.check('after-revocation')
    assert.equal(await request('relay.stopForward', first.entry.id), true)
    const report = process.env.MYGORCA_FORWARD_REPORT
    if (report) {
      writeFileSync(
        report,
        JSON.stringify({
          sha: process.env.GITHUB_SHA,
          run: process.env.GITHUB_RUN_ID,
          attempt: process.env.GITHUB_RUN_ATTEMPT,
          build: readFileSync('out/mygorca-orcad/.build-hash', 'utf8').trim(),
          samePort: true,
          http: true,
          websocket: true,
          nonLoopbackRejected: true,
          controlRejected: true,
          revocationIsolated: true
        }),
        { flag: 'wx' }
      )
    }
    console.log('Primary same-port HTTP and WebSocket forward survived secondary revocation')
  } finally {
    for (const client of clients) {
      client.terminate()
    }
    primary.close()
    secondary.close()
  }
}

export async function checkForward(
  request: <T>(op: string, arg?: string) => Promise<T>,
  environmentId: string,
  env: NodeJS.ProcessEnv,
  cwd: string
) {
  const preview = createHttpServer((_req, res) => res.end('previews'))
  try {
    preview.listen(0, '127.0.0.1')
    await once(preview, 'listening')
    const address = preview.address()
    assert(address && typeof address !== 'string')
    const { localPort } = await request<{ localPort: number }>(
      'relay.forward',
      JSON.stringify({ environmentId, remotePort: address.port })
    )
    const target = `http://127.0.0.1:${localPort}`
    assert.equal(
      await (await fetch(target, { signal: AbortSignal.timeout(8000) })).text(),
      'previews'
    )
    const logout = await runProcess({
      program: process.execPath,
      args: [resolve('out/cli/index.js'), 'auth', 'logout', '--json'],
      env,
      cwd,
      timeoutMs: 12000
    })
    assert.equal(logout.code, 0)
    await assertListenerClosed(localPort)
    assert.equal((await request<unknown[]>('relay.forwards')).length, 0)
    console.log('E2EE HTTP forward and CLI logout passed')
  } finally {
    preview.closeAllConnections()
    preview.close()
  }
}
