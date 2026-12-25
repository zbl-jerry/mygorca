import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const required = [
  'signed-notarized-upgrade',
  'official-egress',
  'two-host-revocation',
  'proxy-matrix-10.4',
  'android-device',
  'compatibility-11.1',
  'rollback-restore'
]

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Only the release operator supplies the reviewed reports. A missing or stale report cannot pass.
export function assessCandidate(candidate, reports) {
  if (reports && (!candidate.signedArtifacts?.desktop || !candidate.signedArtifacts?.android)) {
    throw new Error('Acceptance reports require final signed artifacts')
  }
  const candidateId = sha256(JSON.stringify(candidate))
  const evidence = {}
  const releaseBlocked = []
  for (const check of [...required, 'performance-baseline']) {
    const file = reports && join(reports, candidate.target, `${check}.json`)
    if (file && existsSync(file)) {
      const data = readFileSync(file)
      const report = JSON.parse(data)
      if (report.candidateId !== candidateId || report.check !== check) {
        throw new Error(`Mismatched Mygorca report for ${check}`)
      }
      if (
        report.status === 'pass' &&
        report.reviewedBy?.trim() &&
        Array.isArray(report.observations) &&
        report.observations.length > 0 &&
        report.observations.every((record) => typeof record === 'string' && record.trim())
      ) {
        evidence[check] = sha256(data)
        continue
      }
    }
    if (required.includes(check)) {
      releaseBlocked.push(check)
    }
  }
  return {
    candidateId,
    evidence,
    releaseBlocked,
    performanceMeasured: !!evidence['performance-baseline']
  }
}
