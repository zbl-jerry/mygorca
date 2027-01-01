import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'

type RuntimeSshStateListener = (
  environmentId: string,
  targetId: string,
  state: SshConnectionState
) => void
type RuntimeSshTargetRemovedListener = (environmentId: string, targetId: string) => void
export type RuntimeSshCredentialRequest = {
  requestId: string
  targetId: string
  kind: 'passphrase' | 'password' | 'keyboard-interactive'
  detail: string
  echo?: boolean
}
type RuntimeSshCredentialRequestListener = (
  environmentId: string,
  request: RuntimeSshCredentialRequest
) => void
type RuntimeSshCredentialResolvedListener = (environmentId: string, requestId: string) => void

const stateListeners = new Set<RuntimeSshStateListener>()
const targetRemovedListeners = new Set<RuntimeSshTargetRemovedListener>()
const credentialRequestListeners = new Set<RuntimeSshCredentialRequestListener>()
const credentialResolvedListeners = new Set<RuntimeSshCredentialResolvedListener>()

export function subscribeRuntimeSshStateChanged(listener: RuntimeSshStateListener): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

export function notifyRuntimeSshStateChanged(
  environmentId: string,
  targetId: string,
  state: SshConnectionState
): void {
  for (const listener of stateListeners) {
    listener(environmentId, targetId, state)
  }
}

export function subscribeRuntimeSshTargetRemoved(
  listener: RuntimeSshTargetRemovedListener
): () => void {
  targetRemovedListeners.add(listener)
  return () => {
    targetRemovedListeners.delete(listener)
  }
}

export function notifyRuntimeSshTargetRemoved(environmentId: string, targetId: string): void {
  for (const listener of targetRemovedListeners) {
    listener(environmentId, targetId)
  }
}

export function subscribeRuntimeSshCredentialRequest(
  listener: RuntimeSshCredentialRequestListener
): () => void {
  credentialRequestListeners.add(listener)
  return () => {
    credentialRequestListeners.delete(listener)
  }
}

export function notifyRuntimeSshCredentialRequest(
  environmentId: string,
  request: RuntimeSshCredentialRequest
): void {
  for (const listener of credentialRequestListeners) {
    listener(environmentId, request)
  }
}

export function subscribeRuntimeSshCredentialResolved(
  listener: RuntimeSshCredentialResolvedListener
): () => void {
  credentialResolvedListeners.add(listener)
  return () => {
    credentialResolvedListeners.delete(listener)
  }
}

export function notifyRuntimeSshCredentialResolved(environmentId: string, requestId: string): void {
  for (const listener of credentialResolvedListeners) {
    listener(environmentId, requestId)
  }
}
