import { selfHosted } from '@/lib/self-hosted'
import { hasMygo, isMygoLocalRuntimeEnvironment } from '@/web/preload-api/mygo'

type HostCandidate = { id: string; endpoints?: readonly { endpoint: string }[] }

// MyGo pairs directly with one loopback endpoint. Never infer ownership from labels or host count.
export function getMygoLocalEnvironmentId(
  environments: readonly HostCandidate[] | null | undefined
): string | null {
  if (!selfHosted || !hasMygo() || !environments) {
    return null
  }
  let match: string | null = null
  for (const environment of environments) {
    if (
      environment.id.startsWith('mygorca-') ||
      environment.endpoints?.length !== 1 ||
      !isMygoLocalRuntimeEnvironment(environment)
    ) {
      continue
    }
    if (match !== null || !environment.id.trim()) {
      return null
    }
    match = environment.id
  }
  return match
}
