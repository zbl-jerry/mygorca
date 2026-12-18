import { expect, it } from 'vitest'
import { validateCustomCloudServer } from './custom-cloud-server'

it('accepts auth origins and rejects auth path prefixes', () => {
  const settings = {
    enabled: true,
    authServerUrl: 'https://auth.example.test/',
    clientId: 'desktop',
    relayDirectorUrl: 'https://relay.example.test/'
  }
  expect(validateCustomCloudServer(settings, false)).toEqual({
    enabled: true,
    authServerUrl: 'https://auth.example.test',
    clientId: 'desktop',
    relayDirectorUrl: 'https://relay.example.test'
  })
  expect(
    validateCustomCloudServer(
      { ...settings, authServerUrl: 'https://auth.example.test/orca-auth' },
      false
    )
  ).toBeNull()
})

it('validates optional pushGatewayUrl as an origin', () => {
  const settings = {
    enabled: true,
    authServerUrl: 'https://auth.example.test',
    clientId: 'desktop',
    relayDirectorUrl: 'https://relay.example.test'
  }
  expect(validateCustomCloudServer({ ...settings, pushGatewayUrl: '   ' }, false)).toEqual(settings)
  expect(
    validateCustomCloudServer({ ...settings, pushGatewayUrl: 'https://push.example.test/' }, false)
  ).toEqual({
    ...settings,
    pushGatewayUrl: 'https://push.example.test'
  })
  expect(
    validateCustomCloudServer(
      { ...settings, pushGatewayUrl: 'https://push.example.test/push' },
      false
    )
  ).toBeNull()
  expect(
    validateCustomCloudServer({ ...settings, pushGatewayUrl: 'http://push.example.test' }, false)
  ).toBeNull()
})
