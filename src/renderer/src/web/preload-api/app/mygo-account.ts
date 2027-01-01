import type { OrcaProfileApi } from '../../../../../preload/api/profiles/orca-profile-api'
import { translate } from '@/i18n/i18n'
import { invokeMygo } from '@/web/mygo'

type SignIn = { phase: string; revision: number }

export function mygoAccountApi(): Partial<OrcaProfileApi> {
  const listeners = new Set<() => void>()
  async function mutate<T>(op: string, arg = ''): Promise<T> {
    const result = await invokeMygo<T>(op, arg)
    for (const listener of listeners) {
      listener()
    }
    return result
  }
  const authStatus: OrcaProfileApi['authStatus'] = () => invokeMygo('account.status')
  const list: OrcaProfileApi['list'] = () => invokeMygo('account.list')
  return {
    list,
    authStatus,
    onAuthStatusChanged: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    cloudServerSettings: () => invokeMygo('cloud.settings'),
    testCloudServer: (settings) => invokeMygo('cloud.test', JSON.stringify(settings)),
    switchCloudServer: (settings) => mutate('cloud.switch', JSON.stringify(settings)),
    refreshAuth: () => mutate('account.refresh'),
    signOutCurrent: () => mutate('account.out'),
    cancelSignIn: () => invokeMygo('account.cancel'),
    connectCurrent: async () => {
      let state = await invokeMygo<SignIn>('account.start')
      while (['starting', 'waiting', 'verifying'].includes(state.phase)) {
        state = await invokeMygo<SignIn>('account.wait', String(state.revision))
      }
      const auth = await authStatus()
      if (state.phase === 'cancelled') {
        return { status: 'cancelled', auth }
      }
      if (state.phase !== 'signedIn') {
        return {
          status: 'failed',
          auth,
          error: translate('web.mygo.approvalFailed', 'Approval failed or expired')
        }
      }
      for (const listener of listeners) {
        listener()
      }
      return { status: 'connected', auth, ...(await list()) }
    }
  }
}
