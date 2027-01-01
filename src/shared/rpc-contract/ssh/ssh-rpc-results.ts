import type {
  SshConfigHostListResult,
  SshConfigHostResolution,
  SshConnectionState,
  SshRepoReadoption,
  SshTargetSummary
} from '../../remote-runtime/ssh/ssh-types'
import type { FilesystemPathFlavor } from '../../file-access/filesystem-path-flavor'
import type {
  SshEditableTarget,
  SshEditableTargetAddResult
} from '../../remote-runtime/ssh/ssh-target-management'

export type SshRpcResults = {
  'ssh.addTarget': SshEditableTargetAddResult
  'ssh.browseDir': {
    entries: { name: string; isDirectory: boolean }[]
    resolvedPath: string
    pathFlavor: FilesystemPathFlavor
  }
  'ssh.checkRemoveTarget': { ok: true }
  'ssh.connect': { state: SshConnectionState | null }
  'ssh.disconnect': { disconnected: true }
  'ssh.getState': { state: SshConnectionState | null }
  'ssh.importConfig': { targets: SshEditableTarget[]; repoReadoptions: SshRepoReadoption[] }
  'ssh.listConfigHosts': SshConfigHostListResult
  'ssh.listEditableTargets': { targets: SshEditableTarget[] }
  'ssh.listRemovedTargetLabels': { labels: Record<string, string> }
  'ssh.listTargetSummaries': { targets: SshTargetSummary[] }
  'ssh.listTargets': { targets: SshTargetSummary[] }
  'ssh.needsPassphrasePrompt': { needed: boolean }
  'ssh.removeTarget': { removed: true }
  'ssh.updateTarget': { target: SshEditableTarget }
  'ssh.submitCredential': { submitted: true }
  'ssh.removeTargetWithProjects': {
    failedIds: string[]
    removeError?: string
    cleanupError?: string
  }
  'ssh.resolveConfigHost': { host: SshConfigHostResolution | null }
  'ssh.testConnection': {
    success: boolean
    error?: string
    state?: SshConnectionState
  }
}
