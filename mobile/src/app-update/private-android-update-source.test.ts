import { expect, it, vi } from 'vitest'
import { privateAndroidUpdateSource } from './private-android-update-source'

vi.mock('../distribution', () => ({ selfHosted: true }))

it('accepts only a newer build in the configured private directory, including after a channel change', () => {
  const source = privateAndroidUpdateSource('https://build.example:8443/android/latest.json')
  const update = { version: '100', url: 'https://build.example:8443/android/Mygorca-100.apk' }
  expect(source?.isAvailable?.(update, '99')).toBe(true)
  expect(source?.isAvailable?.(update, '100')).toBe(false)
  expect(
    source?.isAvailable?.({ ...update, url: 'https://build.example/android/Mygorca-100.apk' }, '99')
  ).toBe(false)
  expect(source?.isAvailable?.({ ...update, version: '../redirect' }, '99')).toBe(false)
  for (const endpoint of [
    undefined,
    'http://build.example',
    'https://api.onorca.dev.',
    'https://user@build.example',
    'https://build.example/?secret'
  ]) {
    expect(privateAndroidUpdateSource(endpoint)).toBeNull()
  }
})
