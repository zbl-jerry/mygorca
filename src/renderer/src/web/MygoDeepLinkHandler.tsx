import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'

type DeepLinkDetail = {
  settings?: 'general' | 'advanced' | 'mobile' | 'shortcuts' | 'updates'
  workspace?: string
  session?: string
}

export default function MygoDeepLinkHandler(): null {
  useEffect(() => {
    const onDeepLink = (event: Event) => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const detail: DeepLinkDetail = event.detail
      if (!detail || typeof detail !== 'object') {
        return
      }
      if (detail.workspace) {
        appStoreActions.setActiveWorktree(detail.workspace)
      }
      if (detail.settings) {
        const pane = detail.settings === 'updates' ? 'advanced' : detail.settings
        appStoreActions.openSettingsTarget({ pane, repoId: null })
        appStoreActions.openSettingsPage()
      }
    }
    window.addEventListener('mygorca-deep-link', onDeepLink)
    return () => window.removeEventListener('mygorca-deep-link', onDeepLink)
  }, [])
  return null
}
