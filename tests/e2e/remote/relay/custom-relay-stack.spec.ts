import { randomBytes, randomUUID } from 'node:crypto'
import { request } from 'node:https'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import { expect, type Page } from '@stablyai/playwright-test'
import { test as base } from '../../desktop/electron-fixtures/orca-app'
import { startCustomRelayStack } from './custom-relay-stack'
import { decodePairingOffer } from '../../../../src/shared/remote-runtime/pairing/pairing'
import { readSealedFrame } from '../../../../src/shared/remote-runtime/remote-runtime-sealed-frame'
import { NODE_RELAY_CLIENT_PLATFORM } from '../../../../src/shared/remote-runtime/relay/client/node/node-relay-client-platform'
import { connectRelayRpcClient } from '../../../../src/shared/remote-runtime/relay/client/relay-rpc-client'
import {
  confirmRelayResume,
  installRelayResumeCredential
} from '../../../../src/shared/remote-runtime/relay/client/relay-resume-credential'
import { mintRelayCredential } from '../../../../src/shared/remote-runtime/relay/relay-credential-hash'

type Stack = Awaited<ReturnType<typeof startCustomRelayStack>>
const test = base.extend<{ stack: Stack; envOverride: boolean }>({
  envOverride: [false, { option: true }],
  // Playwright requires destructured fixture arguments.
  // oxlint-disable-next-line no-empty-pattern
  stack: async ({}, provideFixture) => {
    const stack = await startCustomRelayStack()
    try {
      await provideFixture(stack)
    } finally {
      await stack.close()
    }
  },
  orcaAppExtraEnv: async ({ stack, envOverride }, provideFixture) => {
    await provideFixture({
      NODE_EXTRA_CA_CERTS: stack.certPath,
      ORCA_CLOUD_API_URL: envOverride ? stack.authUrl : '',
      ORCA_CLOUD_CLIENT_ID: envOverride ? 'orca-desktop' : '',
      ORCA_RELAY_URL: envOverride ? stack.relayUrl : ''
    })
  }
})

test.beforeEach(async ({ electronApp, stack }) => {
  await electronApp.evaluate(({ shell, session }, certificate) => {
    shell.openExternal = async () => {}
    session.defaultSession.setCertificateVerifyProc((request, callback) => {
      callback(
        request.hostname === '127.0.0.1' && request.certificate.data.trim() === certificate.trim()
          ? 0
          : -3
      )
    })
  }, stack.cert.toString())
})

// Set to capture the Connection choice in both themes for PR screenshots; masks the machine name, network address and QR codes.
const connectionShotDir = process.env.ORCA_E2E_CONNECTION_SHOTS_DIR

async function shootConnection(page: Page, name: string, wholePage = false): Promise<void> {
  if (!connectionShotDir) {
    return
  }
  mkdirSync(connectionShotDir, { recursive: true })
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(scheme === 'dark')
    const file = path.join(connectionShotDir, `${name}.${scheme}.png`)
    await (wholePage
      ? page.screenshot({
          path: file,
          mask: [
            page
              .locator('[data-settings-row]')
              .filter({ has: page.locator('#mobile-machine-name') }),
            page.locator('#mobile-network-interface'),
            page.locator('img[alt="Pairing QR"]')
          ]
        })
      : page.locator('#mobile-connection').screenshot({ path: file }))
  }
  await page.emulateMedia({ colorScheme: null })
}

function http(
  url: string,
  cert: Buffer,
  body?: string
): Promise<{ status: number; location?: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        ca: cert,
        method: body ? 'POST' : 'GET',
        ...(body
          ? {
              headers: {
                'content-type': 'application/x-www-form-urlencoded',
                'content-length': Buffer.byteLength(body)
              }
            }
          : {})
      },
      (res) => {
        res.resume()
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, location: res.headers.location })
        )
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

function phone(offerUrl: string, cert: Buffer, resume?: { token: string; version: number }) {
  const offer = decodePairingOffer(offerUrl)
  if (!offer.relay) {
    throw new Error('Pairing offer omitted relay')
  }
  let reportClose!: (intentional: boolean) => void
  const closed = new Promise<boolean>((resolve) => {
    reportClose = resolve
  })
  const client = connectRelayRpcClient(
    {
      platform: {
        ...NODE_RELAY_CLIENT_PLATFORM,
        createSocket(url, events, headers) {
          const socket = new WebSocket(url, { ca: cert, headers })
          socket.on('open', events.onOpen)
          socket.on('message', (data, binary) => events.onMessage(readSealedFrame(data, binary)))
          socket.on('error', events.onError)
          socket.on('close', (code, reason) => events.onClose(code, reason.toString()))
          return socket
        }
      },
      endpoint: offer.relay,
      credential: resume?.token ?? offer.relay.inviteToken,
      expectedCredentialKind: resume ? 'resume' : 'invite',
      expectedResumeVersion: resume?.version,
      authCredential: { kind: 'token', deviceToken: offer.deviceToken },
      desktopPublicKeyB64: offer.publicKeyB64
    },
    { onClosed: (_error, intentional) => reportClose(intentional) }
  )
  return { client, closed, relayHostId: offer.relay.relayHostId }
}

test('custom relay authenticates, pairs and retires its session', async ({ stack, orcaPage }) => {
  // Relay recovery and two isolated process startups need a longer budget.
  test.setTimeout(240_000)
  await orcaPage.setViewportSize({ width: 1440, height: 1000 })
  await expect
    .poll(
      async () =>
        http(`${stack.authUrl}/healthz`, stack.cert)
          .then((r) => r.status)
          .catch(() => 0),
      { timeout: 30_000 }
    )
    .toBe(200)
  await expect
    .poll(
      async () =>
        http(`${stack.relayUrl}/v1/regions`, stack.cert)
          .then((r) => r.status)
          .catch(() => 0),
      { timeout: 30_000 }
    )
    .toBe(200)
  await orcaPage.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'mobile', repoId: null })
    state.openSettingsPage()
  })
  // Searching for the old standalone group must still land on the Connection choice.
  await orcaPage.getByRole('combobox', { name: 'Search settings' }).fill('custom relay')
  await orcaPage.getByRole('option', { name: /Custom relay server/ }).click()
  await expect(orcaPage.locator('#mobile-connection')).toHaveClass(/settings-target-highlight/)
  const ownRelay = orcaPage.getByRole('radio', { name: /Your own relay/ })
  await ownRelay.click()
  await expect(ownRelay).toHaveAttribute('aria-checked', 'true')
  await orcaPage.getByLabel('Auth server URL').fill('https://127.0.0.1:1')
  await orcaPage.getByLabel('Client ID').fill('orca-desktop')
  await orcaPage.getByLabel('Relay director URL').fill(stack.relayUrl)
  await orcaPage.getByRole('button', { name: 'Test connection' }).click()
  await expect(
    orcaPage.getByText('Auth server: no Orca sign-in service found at this URL')
  ).toBeVisible()
  await expect(orcaPage.getByText('Relay director: connected')).toBeVisible()
  await orcaPage.getByLabel('Auth server URL').fill(stack.authUrl)
  await orcaPage.getByRole('button', { name: 'Test connection' }).click()
  await expect(orcaPage.getByText('Auth server: connected')).toBeVisible()
  await expect(orcaPage.getByText('Relay director: connected')).toBeVisible()
  await shootConnection(orcaPage, 'own-relay-tested')
  await orcaPage.getByRole('button', { name: 'Use this server' }).click()
  await shootConnection(orcaPage, 'switch-dialog', true)
  await orcaPage.getByRole('dialog').getByRole('button', { name: 'Switch servers' }).click()
  await expect(orcaPage.getByRole('dialog')).toBeHidden()
  // Applying the server must leave the own-relay choice selected and ready for sign-in.
  await expect(ownRelay).toHaveAttribute('aria-checked', 'true')
  await expect(orcaPage.getByRole('radio', { name: /Orca Relay/ })).toHaveAttribute(
    'aria-checked',
    'false'
  )
  await shootConnection(orcaPage, 'own-relay-sign-in')
  await orcaPage.getByRole('button', { name: 'Sign in for Relay' }).click()
  let link = ''
  await expect
    .poll(
      async () => {
        link = (await orcaPage.evaluate(() => window.api.orcaProfiles.signInProgress()))?.link ?? ''
        return link
      },
      { timeout: 30_000 }
    )
    .not.toBe('')
  const response = await http(
    link,
    stack.cert,
    new URLSearchParams({ secret: stack.secret }).toString()
  )
  expect(response.status).toBe(303)
  expect(response.location).toBeTruthy()
  const callback = await fetch(response.location!)
  expect(callback.status).toBe(200)
  await expect
    .poll(async () => (await orcaPage.evaluate(() => window.api.orcaProfiles.authStatus())).state, {
      timeout: 30_000
    })
    .toBe('connected')
  const pairing = await orcaPage.evaluate(() =>
    window.api.mobile.getPairingQR({ address: '127.0.0.1', connectionMode: 'automatic' })
  )
  if (!pairing.available) {
    throw new Error(`Pairing failed: ${JSON.stringify(pairing)}`)
  }
  const simulated = phone(pairing.pairingUrl, stack.cert)
  let activePhone: ReturnType<typeof phone> | undefined
  try {
    await expect(simulated.client.sendRequest('status.get', {})).resolves.toMatchObject({
      ok: true
    })
    const resume = { ...mintRelayCredential(randomBytes), reqId: randomUUID() }
    const { installed } = await installRelayResumeCredential(simulated.client, resume)
    await expect(orcaPage.getByText('Ready', { exact: true })).toBeVisible({ timeout: 30_000 })
    await shootConnection(orcaPage, 'own-relay-ready')
    await stack.stopRelay()
    await expect(simulated.closed).resolves.toBe(false)
    await expect(orcaPage.getByText('Unavailable', { exact: true })).toBeVisible({
      timeout: 60_000
    })
    stack.startRelay()
    await expect(orcaPage.getByText('Ready', { exact: true })).toBeVisible({ timeout: 90_000 })
    activePhone = phone(pairing.pairingUrl, stack.cert, {
      token: resume.token,
      version: installed.currentVersion
    })
    await confirmRelayResume(activePhone.client, randomUUID(), activePhone.relayHostId)
    await expect(activePhone.client.sendRequest('status.get', {})).resolves.toMatchObject({
      ok: true
    })
    await orcaPage.getByLabel('Auth server URL').fill('https://127.0.0.1:1')
    await orcaPage.getByLabel('Relay director URL').fill('https://127.0.0.1:1')
    await orcaPage.getByRole('button', { name: 'Apply changes' }).click()
    await orcaPage.getByRole('dialog').getByRole('button', { name: 'Switch servers' }).click()
    await expect(orcaPage.getByRole('dialog')).toBeHidden()
    await expect
      .poll(async () => (await orcaPage.evaluate(() => window.api.orcaProfiles.authStatus())).state)
      .not.toBe('connected')
    await expect(activePhone.closed).resolves.toBe(false)
    await expect.poll(() => stack.relayObservations.liveControls).toBe(0)
    // Signing out for the switch keeps the own-relay choice instead of falling back to LAN.
    await expect(ownRelay).toHaveAttribute('aria-checked', 'true')
    await expect(orcaPage.getByRole('button', { name: 'Sign in for Relay' })).toBeVisible()
    // Leaving the custom server needs the same confirmation; this build has no hosted relay, so LAN is selected.
    await orcaPage.getByRole('radio', { name: /Orca Relay/ }).click()
    await orcaPage.getByRole('dialog').getByRole('button', { name: 'Switch servers' }).click()
    await expect(orcaPage.getByRole('dialog')).toBeHidden()
    await expect(orcaPage.getByRole('radio', { name: /^LAN/ })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await expect(orcaPage.getByLabel('Auth server URL')).toBeHidden()
  } finally {
    activePhone?.client.close()
    simulated.client.close()
  }
})

test.describe('environment override', () => {
  test.use({ envOverride: true })
  test('saved server changes preserve the environment session', async ({ stack, orcaPage }) => {
    await orcaPage.setViewportSize({ width: 1440, height: 1000 })
    await expect
      .poll(
        async () =>
          http(`${stack.authUrl}/healthz`, stack.cert)
            .then((r) => r.status)
            .catch(() => 0),
        { timeout: 30_000 }
      )
      .toBe(200)
    await orcaPage.evaluate(() => {
      const state = window.__store!.getState()
      state.openSettingsTarget({ pane: 'mobile', repoId: null })
      state.openSettingsPage()
    })
    await orcaPage.getByRole('radio', { name: /Orca Relay/ }).click()
    await orcaPage.getByRole('button', { name: 'Sign in for Relay' }).click()
    let link = ''
    await expect
      .poll(
        async () => {
          link =
            (await orcaPage.evaluate(() => window.api.orcaProfiles.signInProgress()))?.link ?? ''
          return link
        },
        { timeout: 30_000 }
      )
      .not.toBe('')
    const response = await http(
      link,
      stack.cert,
      new URLSearchParams({ secret: stack.secret }).toString()
    )
    expect(response.status).toBe(303)
    expect(response.location).toBeTruthy()
    expect((await fetch(response.location!)).status).toBe(200)
    await expect
      .poll(
        async () => (await orcaPage.evaluate(() => window.api.orcaProfiles.authStatus())).state,
        { timeout: 30_000 }
      )
      .toBe('connected')
    const relayOption = orcaPage.getByRole('radio', { name: /Orca Relay/ })
    await expect(relayOption).toHaveAttribute('aria-checked', 'true')
    // Environment variables win, so the UI offers no way to change the server; a saved change must not end the session.
    await orcaPage.getByRole('radio', { name: /Your own relay/ }).click()
    await orcaPage.getByLabel('Auth server URL').fill('https://127.0.0.1:1')
    await orcaPage.getByLabel('Client ID').fill('different-client')
    await orcaPage.getByLabel('Relay director URL').fill('https://127.0.0.1:1')
    await expect(
      orcaPage.getByText(
        'Environment variables override saved settings. Test connection checks the URLs entered here.'
      )
    ).toBeVisible()
    await expect(orcaPage.getByRole('button', { name: 'Use this server' })).toBeDisabled()
    await shootConnection(orcaPage, 'environment-override')
    await orcaPage.evaluate(() =>
      window.api.orcaProfiles.switchCloudServer({
        enabled: true,
        authServerUrl: 'https://127.0.0.1:1',
        clientId: 'different-client',
        relayDirectorUrl: 'https://127.0.0.1:1'
      })
    )
    expect((await orcaPage.evaluate(() => window.api.orcaProfiles.authStatus())).state).toBe(
      'connected'
    )
    await relayOption.click()
    await expect(relayOption).toHaveAttribute('aria-checked', 'true')
    await expect(relayOption).toHaveAttribute('aria-disabled', 'false')
    await expect(orcaPage.getByRole('dialog')).toBeHidden()
    await expect(orcaPage.getByRole('button', { name: /Sign in/ })).toBeHidden()
    await expect(
      orcaPage.getByRole('button', { name: /^(Generate|Regenerate) QR code$/ })
    ).toBeEnabled()
    const pairing = await orcaPage.evaluate(() =>
      window.api.mobile.getPairingQR({ address: '127.0.0.1', connectionMode: 'automatic' })
    )
    if (!pairing.available) {
      throw new Error(`Environment relay pairing failed: ${JSON.stringify(pairing)}`)
    }
    expect(decodePairingOffer(pairing.pairingUrl).relay?.directorUrl).toBe(stack.relayUrl)
    await expect(orcaPage.getByText('Ready', { exact: true })).toBeVisible({ timeout: 30_000 })
    await shootConnection(orcaPage, 'orca-relay-ready')
  })
})
