import { expect, it, vi } from 'vitest'
import {
  githubReleaseAndroidUpdateSource,
  privateAndroidUpdateSource
} from './private-android-update-source'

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

it('resolves newer self-hosted GitHub Releases APKs and rejects upstream or off-repo assets', async () => {
  for (const repo of [
    undefined,
    'stablyai/orca',
    'StablyAI/Orca',
    'bad/repo/path',
    'https://a/b'
  ]) {
    expect(githubReleaseAndroidUpdateSource(repo)).toBeNull()
  }

  const releases = [
    {
      draft: false,
      prerelease: true,
      html_url: 'https://github.com/zbl-jerry/mygorca/releases/tag/v0.2.0-rc1',
      assets: [
        {
          name: 'Mygorca-0.0.84-99.apk',
          browser_download_url:
            'https://github.com/zbl-jerry/mygorca/releases/download/v0.2.0-rc1/Mygorca-0.0.84-99.apk'
        }
      ]
    },
    {
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/zbl-jerry/mygorca/releases/tag/v0.1.2',
      assets: [
        {
          name: 'Mygorca-0.0.83-62-fcm.apk',
          browser_download_url:
            'https://github.com/zbl-jerry/mygorca/releases/download/v0.1.2/Mygorca-0.0.83-62-fcm.apk'
        },
        {
          name: 'Mygorca-0.0.83-62.apk',
          browser_download_url:
            'https://github.com/zbl-jerry/mygorca/releases/download/v0.1.2/Mygorca-0.0.83-62.apk'
        }
      ]
    }
  ]

  const fetchImpl = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(releases), { status: 200 })
  )
  const source = githubReleaseAndroidUpdateSource('zbl-jerry/mygorca', false, fetchImpl)
  expect(source).not.toBeNull()
  await expect(source!.check('57', new AbortController().signal)).resolves.toEqual({
    kind: 'available',
    version: '0.0.83 (62)',
    url: 'https://github.com/zbl-jerry/mygorca/releases/download/v0.1.2/Mygorca-0.0.83-62.apk'
  })
  await expect(source!.check('62', new AbortController().signal)).resolves.toEqual({
    kind: 'current'
  })
  expect(
    source!.isAvailable?.(
      {
        version: '0.0.83 (62)',
        url: 'https://github.com/evil/other/releases/download/v0.1.2/Mygorca-0.0.83-62.apk'
      },
      '57'
    )
  ).toBe(false)
})
