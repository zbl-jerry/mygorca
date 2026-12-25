import { z } from 'zod'
import {
  createPairingRelaySchema,
  isCanonicalBase64Key
} from '../../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { deriveRelayHostId } from '../../../mobile-cloud-relay/director/relay-http-client'

const version = 'mygorca-runtime-relay-v1'
const prefix = `${version}:`

function schema() {
  return z.strictObject({
    type: z.literal(version),
    scope: z.literal('runtime'),
    publicKeyB64: z.string().refine(isCanonicalBase64Key),
    pairedDeviceId: z.uuid(),
    deviceToken: z.string().regex(/^[a-f0-9]{48}$/),
    relay: createPairingRelaySchema()
  })
}

type Invitation = z.infer<ReturnType<typeof schema>>

function validate(value: unknown, director: string): Invitation {
  const parsed = schema().safeParse(value)
  if (parsed.success) {
    const { relay, publicKeyB64 } = parsed.data
    if (
      relay.directorUrl === director &&
      relay.cellUrl === director &&
      deriveRelayHostId(Buffer.from(publicKeyB64, 'base64')) === relay.relayHostId
    ) {
      return parsed.data
    }
  }
  throw new Error('Invalid, expired or mismatched Mygorca Relay invitation')
}

export function encodeRuntimeRelayInvite(
  input: Omit<Invitation, 'type' | 'scope'>,
  director: string
): string {
  const invite = validate({ ...input, type: version, scope: 'runtime' }, director)
  return prefix + Buffer.from(JSON.stringify(invite)).toString('base64url')
}

export function parseRuntimeRelayInvite(code: string, director: string): Invitation {
  if (
    code.length > 8192 ||
    !code.startsWith(prefix) ||
    !/^[\w-]+$/.test(code.slice(prefix.length))
  ) {
    throw new Error('Unsupported Mygorca Relay invitation')
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(code.slice(prefix.length), 'base64url').toString())
  } catch {
    throw new Error('Malformed Mygorca Relay invitation')
  }
  return validate(value, director)
}
