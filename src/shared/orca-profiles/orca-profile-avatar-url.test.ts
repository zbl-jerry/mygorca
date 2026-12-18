import { expect, it } from 'vitest'
import { normalizeOrcaProfileAvatarUrl } from './orca-profile-avatar-url'

it('accepts public-style HTTPS avatar URLs and rejects unsafe destinations', () => {
  expect(normalizeOrcaProfileAvatarUrl(' HTTPS://cdn.example.com/avatar?size=72#ignored ')).toBe(
    'https://cdn.example.com/avatar?size=72'
  )
  for (const unsafe of [
    'http://cdn.example.com/avatar',
    'data:image/png;base64,iVBOR',
    'https://user:password@cdn.example.com/avatar',
    'https://0x7f000001/avatar',
    'https://[::1]/avatar',
    'https://office.local./avatar',
    'https://app.localhost/avatar',
    'https://cdn.example.com:6768/avatar',
    `https://cdn.example.com/${'x'.repeat(2048)}`
  ]) {
    expect(normalizeOrcaProfileAvatarUrl(unsafe)).toBeUndefined()
  }
})
