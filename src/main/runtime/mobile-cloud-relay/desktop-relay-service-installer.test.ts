import { expect, it } from 'vitest'
import type { DesktopRelayService } from './desktop-relay-service'
import { createDesktopRelayServiceInstaller } from './desktop-relay-service-installer'

it('a stopped installer cannot publish a relay service that finishes construction later', async () => {
  const started = Promise.withResolvers<void>()
  const built = Promise.withResolvers<DesktopRelayService>()
  let active = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer only calls start or stop.
  const service = {
    start: () => {
      active = true
    },
    stop: () => {
      active = false
    }
  } as DesktopRelayService
  const installer = createDesktopRelayServiceInstaller({
    runtimeRpc: { setMobileRelayPairingProvider: () => {} },
    whenNetworkReady: Promise.resolve(),
    isFenced: () => false,
    create: () => {
      started.resolve()
      return built.promise
    },
    onInstalled: () => {}
  })

  const pending = installer.ensure()
  await started.promise
  installer.stop()
  const lateAuthChange = installer.authChanged()
  built.resolve(service)

  await expect(pending).resolves.toBe(false)
  await expect(lateAuthChange).resolves.toBe(false)
  expect(active).toBe(false)
  await expect(installer.ensure()).resolves.toBe(false)
})
