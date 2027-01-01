import '../assets/renderer.css'

import { Suspense, useState } from 'react'
import { ignoreAnimationIterationEvents } from '@/app-shell/startup/ignore-animation-iteration-events'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import ReactDOM from 'react-dom/client'
import { applyMygoHiddenTitleBarToDocument, hasMygo, isMygoLocalEndpoint } from './preload-api/mygo'
import { MygoTitleBarDragStrip } from './MygoTitleBarDragStrip'
import { MIGRATED_DEVICE_TOKEN_PREFIX } from './runtime/security/web-runtime-credential-source'
import WebConnect from './pairing/WebConnect'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import {
  readPairingLinkProblem,
  clearPairingInputFromAddressBar,
  decideWebPairingStartup,
  parseWebPairingInput,
  readPairingInputFromLocation
} from './pairing/web-pairing'
import {
  createStoredWebRuntimeEnvironment,
  readStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment,
  type StoredWebRuntimeEnvironment
} from './pairing/web-runtime-environment'
import { installWebPreloadApi } from './web-preload-api'
import { applyWindowMaterialToDocument } from '../app-shell/appearance/window-material-runtime'
import { initWebDeviceKeySupport } from './runtime/security/web-device-key-support'
import { startWebPresenceReporter } from './runtime/client/web-presence-reporter'
import { credentialFor, pairingRevisionOf } from './runtime/client/web-runtime-session'
import {
  isWebRuntimeUnauthorizedError,
  WebRuntimeClientError
} from './runtime/client/web-runtime-client-error'
import { WebPairingSecurityNotice } from './pairing/WebPairingSecurityNotice'
// Its listeners must attach before the keyboard router, which stops keys they need to see.
import '../lib/keyboard/keyboard-input-modality'
import { I18nProvider } from '../i18n/I18nProvider'
import { useTranslate } from '@/i18n/use-translate'
import { selfHosted } from '@/lib/self-hosted'
import { installOsFileDropCancellationGuard } from '../lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from '../lib/overlay-interaction/body-overlay-attributes'
import { installAppKeyboardRouter } from '../lib/keyboard/app-keyboard-router'

const disposeOsFileDropGuard = installOsFileDropCancellationGuard()
import.meta.hot?.dispose(disposeOsFileDropGuard)
const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)
applyMygoHiddenTitleBarToDocument()
installAppKeyboardRouter()
ignoreAnimationIterationEvents()
if (selfHosted) {
  document.title = 'Mygorca'
}
const stopWebPresenceReporter = startWebPresenceReporter()
import.meta.hot?.dispose(stopWebPresenceReporter)
const HostProxyChangeNotice = lazy(() => import('./HostProxyChangeNotice'))
const MygoDeepLinkHandler = lazy(() => import('./MygoDeepLinkHandler'))
const App = lazy(() => import('../App'))

type WebRootProps = {
  /** Revision of the saved pairing whose sign-in key was gone at page load; a newer pairing is usable. */
  keylessPairingRevision: number | null
}

function WebRoot({ keylessPairingRevision }: WebRootProps): React.JSX.Element {
  const [startupState, setStartupState] = useState<
    | { kind: 'ready' }
    | { kind: 'invalid-local-pairing' }
    | {
        kind: 'connect'
        initialPairingInput: string | null
        pairingLinkProblem: ReturnType<typeof readPairingLinkProblem>
        confirmReplacingSavedServer: boolean
        canKeepSavedServer: boolean
      }
  >(() => {
    const { search, hash } = window.location
    const initialPairingInput =
      hasMygo() && (search || (hash && !hash.startsWith('#pairing=')))
        ? (clearPairingInputFromAddressBar(), null)
        : readPairingInputFromLocation(window.location)
    const stored = readStoredWebRuntimeEnvironment()
    if (hasMygo()) {
      clearPairingInputFromAddressBar()
      if (initialPairingInput) {
        const offer = parseWebPairingInput(initialPairingInput)
        if (offer?.scope !== 'runtime' || !isMygoLocalEndpoint(offer.endpoint)) {
          return { kind: 'invalid-local-pairing' }
        }
      } else if (!isSavedLocalPairing(stored)) {
        return { kind: 'invalid-local-pairing' }
      }
    }
    const canUseSavedServer =
      stored !== null && pairingRevisionOf(stored) !== keylessPairingRevision
    const decision = decideWebPairingStartup({ initialPairingInput, storedEnvironment: stored })
    const hasPairingInput =
      decision.kind === 'auto-save-runtime-offer' ||
      decision.kind === 'confirm-replace-saved-server' ||
      (decision.kind === 'show-connect' && decision.initialPairingInput !== null)
    if (hasPairingInput) {
      clearPairingInputFromAddressBar()
    }
    // Only replace a usable saved server after WebConnect succeeds (MyGo local offers are already validated).
    if (decision.kind === 'auto-save-runtime-offer' && (!canUseSavedServer || hasMygo())) {
      saveStoredWebRuntimeEnvironment(
        createStoredWebRuntimeEnvironment({
          name: selfHosted ? 'Mygorca Server' : 'Orca Server',
          offer: decision.offer,
          previousEnvironment: stored
        })
      )
      return { kind: 'ready' }
    }
    if (decision.kind === 'use-stored-environment' && canUseSavedServer) {
      return { kind: 'ready' }
    }
    if (hasMygo() && decision.kind === 'use-stored-environment') {
      return { kind: 'invalid-local-pairing' }
    }
    return {
      kind: 'connect',
      initialPairingInput: hasPairingInput ? initialPairingInput : null,
      pairingLinkProblem: hasPairingInput ? null : readPairingLinkProblem(window.location),
      confirmReplacingSavedServer: decision.kind === 'confirm-replace-saved-server',
      canKeepSavedServer: canUseSavedServer
    }
  })

  if (startupState.kind === 'invalid-local-pairing') {
    return <MygoStartupError storage={false} />
  }
  if (startupState.kind === 'connect') {
    return (
      <WebConnect
        initialPairingInput={startupState.initialPairingInput}
        pairingLinkProblem={startupState.pairingLinkProblem}
        confirmReplacingSavedServer={startupState.confirmReplacingSavedServer}
        canKeepSavedServer={startupState.canKeepSavedServer}
        onConnected={() => setStartupState({ kind: 'ready' })}
      />
    )
  }

  installWebPreloadApi()
  applyWindowMaterialToDocument()
  return (
    <>
      <Suspense
        fallback={
          <div className="min-h-dvh bg-background">
            <MygoTitleBarDragStrip />
          </div>
        }
      >
        <App />
        {hasMygo() && <HostProxyChangeNotice />}
        {hasMygo() && <MygoDeepLinkHandler />}
      </Suspense>
      <WebPairingSecurityNotice />
    </>
  )
}

function WebRootBoundary(props: WebRootProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="web.root"
      surface="web-root"
      title={t('app.recoverableError.webTitle', 'Orca web hit a renderer error.')}
      description={t(
        'app.recoverableError.webDescription',
        'Retry the web client or reconnect to the paired runtime.'
      )}
    >
      <WebRoot {...props} />
    </RecoverableRenderErrorBoundary>
  )
}

function MygoStartupError({ storage }: { storage: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="alert"
      className="flex min-h-dvh items-center justify-center bg-background p-6 text-sm text-foreground"
    >
      <MygoTitleBarDragStrip />
      {storage
        ? t(
            'web.mygo.keyStorage',
            'Mygorca could not access the local device key. Automatic retries have stopped. Reopen Mygorca to try again.'
          )
        : t(
            'web.mygo.localPairing',
            'Mygorca could not verify the local pairing. Choose Host → Repair Local Pairing to replace the device key.'
          )}
    </div>
  )
}

function isSavedLocalPairing(stored: StoredWebRuntimeEnvironment | null): boolean {
  const endpoint = stored?.endpoints[0]
  return (
    !!endpoint &&
    stored?.endpoints.length === 1 &&
    isMygoLocalEndpoint(endpoint.endpoint) &&
    endpoint.deviceToken?.startsWith(MIGRATED_DEVICE_TOKEN_PREFIX)
  )
}

async function readKeylessPairingRevision(): Promise<number | null> {
  const stored = readStoredWebRuntimeEnvironment()
  if (!stored || (hasMygo() && !isSavedLocalPairing(stored))) {
    return null
  }
  try {
    await credentialFor(stored).nextPlan(false)
    return null
  } catch (error) {
    if (
      hasMygo() &&
      !(error instanceof WebRuntimeClientError && error.reason === 'device-revoked')
    ) {
      throw error
    }
    return isWebRuntimeUnauthorizedError(error) ? pairingRevisionOf(stored) : null
  }
}

async function startWeb(): Promise<void> {
  const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement)
  let keylessPairingRevision: number | null = null
  try {
    await initWebDeviceKeySupport()
    // A local invitation is validated by WebRoot; do not unlock the old pairing to replace it.
    const localInvitation =
      hasMygo() &&
      !window.location.search &&
      window.location.hash.startsWith('#pairing=') &&
      readPairingInputFromLocation(window.location)
    if (!localInvitation) {
      keylessPairingRevision = await readKeylessPairingRevision()
    }
  } catch (error) {
    if (hasMygo()) {
      clearPairingInputFromAddressBar()
      root.render(
        <I18nProvider>
          <MygoStartupError storage />
        </I18nProvider>
      )
      return
    }
    console.warn('[web] Device key probe failed', error)
  }
  root.render(
    <I18nProvider>
      <WebRootBoundary keylessPairingRevision={keylessPairingRevision} />
    </I18nProvider>
  )
}

void startWeb()
