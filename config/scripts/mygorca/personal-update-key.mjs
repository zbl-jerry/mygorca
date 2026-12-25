import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { checkPrivate } from '../../../mygo-desktop/local-signing.mjs'

process.umask(0o077)
const home = join(homedir(), '.mygorca')
const directory = join(home, 'macos')
const file = join(directory, 'personal-update.key')
checkPrivate(home, true)
checkPrivate(directory, true)
if (!existsSync(file)) {
  const { privateKey } = generateKeyPairSync('ed25519')
  const { d, x } = privateKey.export({ format: 'jwk' })
  const key = Buffer.concat([Buffer.from(d, 'base64url'), Buffer.from(x, 'base64url')])
  writeFileSync(file, key.toString('base64'), { flag: 'wx', mode: 0o600 })
}
checkPrivate(file)
const key = Buffer.from(readFileSync(file, 'utf8'), 'base64')
assert.equal(key.length, 64)
console.log(key.subarray(32).toString('base64'))
