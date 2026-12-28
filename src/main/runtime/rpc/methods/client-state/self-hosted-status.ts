import { hostClaudeProfiles } from '../../../../claude/claude-env-profiles'
import { describeHostProxy } from '../../../../network/host-proxy-status'
import { readNetworkProxySettings } from '../../../../network/network-proxy-settings-source'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

function requireSelfHostedPerson(context: RpcContext): void {
  if (
    process.env.ORCA_SELF_HOSTED !== '1' ||
    context.orchestrationCaller ||
    context.callerScope?.kind === 'bot-share' ||
    !isPersonCaller(context)
  ) {
    throw new InvalidArgumentError('A self-hosted desktop user is required.')
  }
}

export const SELF_HOSTED_STATUS_METHODS = [
  defineMethod({
    name: 'claude.profiles.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_, context) => {
      requireSelfHostedPerson(context)
      const profiles = hostClaudeProfiles()
      if (!profiles) {
        throw new Error('Claude profiles unavailable')
      }
      return profiles.list()
    }
  }),
  defineMethod({
    name: 'settings.proxyStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_, context) => {
      requireSelfHostedPerson(context)
      const settings = readNetworkProxySettings()
      if (!settings) {
        throw new InvalidArgumentError('Host proxy settings unavailable.')
      }
      return describeHostProxy(settings)
    }
  }),
  defineMethod({
    name: 'preflight.externalTools',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_, context) => {
      requireSelfHostedPerson(context)
      return (await import('../preflight/external-tools')).detectExternalTools()
    }
  })
]
