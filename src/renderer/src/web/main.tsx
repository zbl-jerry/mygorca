import '../assets/renderer.css'

import { Suspense, useMemo, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import ReactDOM from 'react-dom/client'
import { hasMygo, isMygoLocalEndpoint } from './preload-api/mygo'
import { MIGRATED_DEVICE_TOKEN_PREFIX } from './runtime/security/web-runtime-credential-source'
import WebConnect from './pairing/WebConnect'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import {
  clearPairingInputFromAddressBar,
  decideWebPairingStartup,
  parseWebPairingInput,
  readPairingInputFromLocation
} from './pairing/web-pairing'
import {
  createStoredWebRuntimeEnvironment,
  readStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment
} from './pairing/web-runtime-environment'
import { installWebPreloadApi } from './web-preload-api'
import { applyWindowMaterialToDocument } from '../app-shell/appearance/window-material-runtime'
import { initWebDeviceKeySupport } from './runtime/security/web-device-key-support'
import { startWebPresenceReporter } from './runtime/client/web-presence-reporter'
import { pairingRevisionOf, readKeylessPairingRevision } from './runtime/client/web-runtime-session'
import { WebPairingSecurityNotice } from './pairing/WebPairingSecurityNotice'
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
installAppKeyboardRouter()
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
  const initialPairingInput = useMemo(() => {
    const { search, hash } = window.location
    if (hasMygo() && (search || (hash && !hash.startsWith('#pairing=')))) {
      clearPairingInputFromAddressBar()
      return null
    }
    return readPairingInputFromLocation(window.location)
  }, [])
  // Why: current runtime links carry scope metadata. Runtime-scope offers keep
  // the instant save path; mobile/legacy-unknown offers must be shown/probed.
  const startupDecision = useMemo(() => {
    const storedEnvironment = readStoredWebRuntimeEnvironment()
    if (hasMygo()) {
      clearPairingInputFromAddressBar()
      if (initialPairingInput) {
        const offer = parseWebPairingInput(initialPairingInput)
        if (offer?.scope !== 'runtime' || !isMygoLocalEndpoint(offer.endpoint)) {
          return { kind: 'invalid-local-pairing' } as const
        }
      } else {
        const endpoint = storedEnvironment?.endpoints[0]
        if (
          !endpoint ||
          storedEnvironment?.endpoints.length !== 1 ||
          !isMygoLocalEndpoint(endpoint.endpoint) ||
          !endpoint.deviceToken?.startsWith(MIGRATED_DEVICE_TOKEN_PREFIX)
        ) {
          return { kind: 'invalid-local-pairing' } as const
        }
      }
    }
    const decision = decideWebPairingStartup({ initialPairingInput, storedEnvironment })
    if (
      decision.kind === 'auto-save-runtime-offer' ||
      decision.kind === 'confirm-replace-saved-server' ||
      (decision.kind === 'show-connect' && decision.initialPairingInput !== null)
    ) {
      clearPairingInputFromAddressBar()
    }
    return decision
  }, [initialPairingInput])
  const [hasEnvironment, setHasEnvironment] = useState(() => {
    if (startupDecision.kind === 'auto-save-runtime-offer') {
      saveStoredWebRuntimeEnvironment(
        createStoredWebRuntimeEnvironment({
          name: selfHosted ? 'Mygorca Server' : 'Orca Server',
          offer: startupDecision.offer,
          previousEnvironment: readStoredWebRuntimeEnvironment()
        })
      )
      return true
    }
    // Why keep it stored: re-pairing reuses its id, which this browser's saved sessions are keyed by.
    const stored = readStoredWebRuntimeEnvironment()
    return (
      startupDecision.kind === 'use-stored-environment' &&
      stored !== null &&
      pairingRevisionOf(stored) !== keylessPairingRevision
    )
  })

  if (startupDecision.kind === 'invalid-local-pairing') {
    return <MygoStartupError storage={false} />
  }
  if (!hasEnvironment) {
    return (
      <WebConnect
        initialPairingInput={
          startupDecision.kind === 'show-connect' ||
          startupDecision.kind === 'confirm-replace-saved-server'
            ? startupDecision.initialPairingInput
            : null
        }
        confirmReplacingSavedServer={startupDecision.kind === 'confirm-replace-saved-server'}
        onConnected={() => setHasEnvironment(true)}
      />
    )
  }

  installWebPreloadApi()
  applyWindowMaterialToDocument()
  return (
    <>
      <Suspense fallback={<div className="min-h-dvh bg-background" />}>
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
      {storage
        ? t(
            'web.mygo.keyStorage',
            'Mygorca cannot store a device key. A secure context, Ed25519 WebCrypto and writable IndexedDB are required.'
          )
        : t(
            'web.mygo.localPairing',
            'Mygorca could not verify the local pairing. Choose Host → Repair Local Pairing to replace the device key.'
          )}
    </div>
  )
}

async function startWeb(): Promise<void> {
  const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement)
  let keylessPairingRevision: number | null = null
  try {
    await initWebDeviceKeySupport()
    keylessPairingRevision = await readKeylessPairingRevision()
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
