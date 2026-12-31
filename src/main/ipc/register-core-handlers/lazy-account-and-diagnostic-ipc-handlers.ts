import { isSelfHostedBuild } from '../../../shared/self-hosted/feature-policy'
import { registerLazyRateLimitHandlers } from '../lazy-rate-limits-handlers'
import { registerLazyClaudeAccountHandlers } from '../accounts/lazy-claude-accounts-handlers'
import type { ClaudeAccountService } from '../../claude-accounts/service'
import type { CodexAccountService } from '../../codex-accounts/service'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

const LOCAL_DIAGNOSTICS_CHANNELS = [
  'diagnostics:getStatus',
  'diagnostics:collectBundle',
  'diagnostics:openBundlePreview',
  'diagnostics:discardBundlePreview'
] as const

export const DIAGNOSTICS_CHANNELS = [
  ...LOCAL_DIAGNOSTICS_CHANNELS,
  'diagnostics:uploadBundle',
  'diagnostics:deleteBundle'
] as const

export const DEVELOPER_PERMISSION_CHANNELS = [
  'developerPermissions:getStatus',
  'developerPermissions:request',
  'developerPermissions:openSettings',
  'developerPermissions:testLocalNetworkConnection'
] as const

export function registerLazyDeveloperPermissionHandlers(): void {
  registerLazyIpcHandleGroup(DEVELOPER_PERMISSION_CHANNELS, async (ipc) => {
    const { registerDeveloperPermissionHandlers } =
      await import('../developer-permissions/developer-permissions')
    registerDeveloperPermissionHandlers(ipc)
  })
}

export const COMPUTER_USE_PERMISSION_CHANNELS = [
  'computerUsePermissions:openSetup',
  'computerUsePermissions:getStatus',
  'computerUsePermissions:reset'
] as const

const OPENCODE_GO_CREDENTIALS_CHANNELS = [
  'opencodeGoCredentials:getStatus',
  'opencodeGoCredentials:saveApiKey',
  'opencodeGoCredentials:clearApiKey'
] as const

const MINIMAX_CREDENTIALS_CHANNELS = [
  'minimaxCredentials:getStatus',
  'minimaxCredentials:saveCookie',
  'minimaxCredentials:clearCookie',
  'minimaxCredentials:saveApiKey',
  'minimaxCredentials:clearApiKey'
] as const

const ZCODE_PLAN_CREDENTIALS_CHANNELS = [
  'zcodePlanCredentials:getStatus',
  'zcodePlanCredentials:saveApiKey',
  'zcodePlanCredentials:clearApiKey'
] as const

const DEEPSEEK_CREDENTIALS_CHANNELS = [
  'deepseekCredentials:getStatus',
  'deepseekCredentials:saveApiKey',
  'deepseekCredentials:clearApiKey'
] as const

const GROK_ACCOUNT_CHANNELS = ['grokAccounts:getStatus'] as const

const CURSOR_ACCOUNT_CHANNELS = ['cursorAccounts:getStatus'] as const

const COPILOT_ACCOUNT_CHANNELS = ['copilotAccounts:getStatus'] as const

type ProviderIpcServices = {
  codexAccounts: CodexAccountService
  claudeAccounts: ClaudeAccountService
  rateLimits: RateLimitService
}

export function providerIpcServices(
  codexAccounts: CodexAccountService | null,
  claudeAccounts: ClaudeAccountService | null,
  rateLimits: RateLimitService | null
): ProviderIpcServices | null {
  if (isSelfHostedBuild()) {
    return null
  }
  if (!codexAccounts || !claudeAccounts || !rateLimits) {
    throw new Error('Account services must be initialized before core handlers')
  }
  return { codexAccounts, claudeAccounts, rateLimits }
}

export function registerLazyAccountAndDiagnosticIpcHandlers(
  providers: ProviderIpcServices | null,
  store: Store,
  runtime: OrcaRuntimeService
): void {
  if (providers) {
    registerLazyClaudeAccountHandlers(providers.claudeAccounts, (change, held) =>
      runtime.parts.usageLimits.moveRunningClaudePanes(change, held)
    )
  }
  const channels = isSelfHostedBuild() ? LOCAL_DIAGNOSTICS_CHANNELS : DIAGNOSTICS_CHANNELS
  registerLazyIpcHandleGroup(channels, async (ipc) => {
    const { registerDiagnosticsHandlers } = await import('../diagnostics')
    registerDiagnosticsHandlers(ipc)
  })

  registerLazyIpcHandleGroup(['diagnostics:readFrameWindowState'], async (ipc) => {
    const { registerFrameWindowStateHandler } = await import('../frame-window-state')
    registerFrameWindowStateHandler(ipc)
  })

  registerLazyDeveloperPermissionHandlers()

  if (!isSelfHostedBuild()) {
    registerLazyIpcHandleGroup(COMPUTER_USE_PERMISSION_CHANNELS, async (ipc) => {
      const { registerComputerUsePermissionHandlers } = await import('../computer-use-permissions')
      registerComputerUsePermissionHandlers(ipc)
    })
  }
  if (providers) {
    const { rateLimits, codexAccounts } = providers
    registerCredentialHandlers(rateLimits)
    registerLazyRateLimitHandlers(rateLimits, codexAccounts, () => store.getSettings())
  }
}

function registerCredentialHandlers(rateLimits: RateLimitService): void {
  registerLazyIpcHandleGroup(OPENCODE_GO_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerOpenCodeGoCredentialsHandlers } =
      await import('../accounts/opencode-go-credentials')
    registerOpenCodeGoCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(MINIMAX_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerMiniMaxCredentialsHandlers } = await import('../accounts/minimax-credentials')
    registerMiniMaxCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(ZCODE_PLAN_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerZcodePlanCredentialsHandlers } =
      await import('../accounts/zcode-plan-credentials')
    registerZcodePlanCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(DEEPSEEK_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerDeepSeekCredentialsHandlers } = await import('../accounts/deepseek-credentials')
    registerDeepSeekCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(GROK_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerGrokAccountHandlers } = await import('../accounts/grok-accounts')
    registerGrokAccountHandlers(ipc)
  })

  registerLazyIpcHandleGroup(CURSOR_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerCursorAccountHandlers } = await import('../accounts/cursor-accounts')
    registerCursorAccountHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(COPILOT_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerCopilotAccountHandlers } = await import('../accounts/copilot-accounts')
    registerCopilotAccountHandlers(ipc)
  })
}

export function registerLazyDiagnosticsHandlers(): void {
  registerLazyIpcHandleGroup(DIAGNOSTICS_CHANNELS, async (ipc) => {
    const { registerDiagnosticsHandlers } = await import('../diagnostics')
    registerDiagnosticsHandlers(ipc)
  })

  registerLazyIpcHandleGroup(['diagnostics:readFrameWindowState'], async (ipc) => {
    const { registerFrameWindowStateHandler } = await import('../frame-window-state')
    registerFrameWindowStateHandler(ipc)
  })
}

export function registerLazyComputerUsePermissionHandlers(): void {
  registerLazyIpcHandleGroup(COMPUTER_USE_PERMISSION_CHANNELS, async (ipc) => {
    const { registerComputerUsePermissionHandlers } = await import('../computer-use-permissions')
    registerComputerUsePermissionHandlers(ipc)
  })
}
