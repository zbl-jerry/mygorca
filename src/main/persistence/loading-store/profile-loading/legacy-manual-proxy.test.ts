import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { getSecretStore } from '../../../../shared/secure-storage/secret-store'
import { executionHostProxy, ProxySettingsError } from '../../../network/execution-host-proxy'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from '../../persistence-test-harness'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-legacy-proxy-'))
})

afterEach(async () => {
  await closeTestStores()
  vi.restoreAllMocks()
  rmSync(testState.dir, { recursive: true, force: true })
})

it.each(['unavailable', 'failed'])(
  'blocks a legacy manual route while decryption is %s',
  async (status) => {
    const profile = getDefaultPersistedState(testState.dir)
    const secrets = getSecretStore()
    const url = 'http://proxy.example:3128'
    const blob = secrets.encryptString(url).toString('base64')
    delete profile.settings.hostProxyMode
    profile.settings.httpProxyUrl = blob
    writeDataFile(profile)
    if (status === 'unavailable') {
      vi.spyOn(secrets, 'isEncryptionAvailable').mockReturnValue(false)
    } else {
      vi.spyOn(secrets, 'decryptString').mockImplementation(() => {
        throw new Error('Cannot open secret')
      })
    }
    const store = createStore()
    const settings = store.getSettings()
    expect(settings.httpProxyUrl).toBe('')
    expect(() => executionHostProxy(settings, [], {}, () => ({}))).toThrow(ProxySettingsError)
    expect(() => executionHostProxy(settings, [], { ALL_PROXY: 'http://other.example' })).toThrow(
      ProxySettingsError
    )
    store.updateSettings({ httpProxyBypassRules: 'localhost' })
    await store.flushAsync()
    await closeTestStores()
    expect(readPersistedState().settings.httpProxyUrl).toBe(blob)
    vi.restoreAllMocks()
    expect(executionHostProxy(createStore().getSettings(), [], {}, () => ({})).HTTPS_PROXY).toBe(
      url
    )
  }
)
