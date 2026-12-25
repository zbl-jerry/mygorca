import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bundleSwap } from './manual-start.mjs'

test(
  'preparing the marker and swapping the bundle can be retried after failure',
  {
    skip: process.platform !== 'darwin'
  },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mygorca-swap-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const target = join(root, 'Mygorca.app')
    const prev = join(root, '.Mygorca.app.previous')
    const staged = join(root, 'new.app')
    const swap = (inject = '') =>
      spawnSync('/bin/bash', ['-c', `${inject}\n${bundleSwap}`], {
        env: {
          work: mkdtempSync(join(root, 'work-')),
          target,
          prev,
          new: staged,
          version: '1.4.214.28',
          ORCA_BACKGROUND_LAUNCH: '1'
        }
      })
    mkdirSync(target)
    const original = statSync(target).ino
    mkdirSync(staged)
    const replacement = statSync(staged).ino
    for (const inject of [
      'function printf { return 1; }',
      'function /usr/bin/stat { [[ $3 != */update ]] && command /usr/bin/stat "$@"; }',
      'function /bin/link { return 1; }'
    ]) {
      assert.equal(swap(inject).status, 1)
      assert.equal(statSync(target).ino, original)
      assert.equal(existsSync(prev), false, inject)
    }

    assert.equal(swap('new="$work/missing.app"').status, 1)
    assert.equal(statSync(target).ino, original)
    assert.equal(existsSync(prev), false)

    assert.equal(swap().status, 0)
    assert.equal(statSync(target).ino, replacement)
    assert.equal(statSync(join(prev, 'Mygorca.app')).ino, original)
    assert.equal(readFileSync(join(prev, 'update'), 'utf8'), '1.4.214.28\n')
  }
)
