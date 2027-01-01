import { hasMygo } from '@/web/preload-api/mygo'
import { useId, useRef, useState } from 'react'
import { Badge } from '../../ui/badge'
import { translate } from '../../../i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { cn } from '@/lib/class-names'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type {
  MobileRelayStatus,
  MobileRelayStatusDetail
} from '#shared/remote-runtime/relay/mobile-relay-status'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { MobilePairingPathOption } from './MobilePairingPathOption'
import { MobileRelaySignInPanel } from './MobileRelaySignInPanel'
import { MobileCustomRelayFields } from './MobileCustomRelayFields'
import { MobileRelayServerSwitchDialog } from './MobileRelayServerSwitchDialog'
import { useCustomRelayServer } from './use-custom-relay-server'
import { RelayCellLine, relayCellLabel } from './RelayCellLine'
import { RelayUnavailableBadge } from './RelayUnavailableBadge'
import { relayClockSkewMessage } from '../relay-clock-skew-message'
import { relayMintFailureReason, relayOfflineReason } from '../relay-unavailable-reason'
import { useMobileRelayStatus } from '../use-mobile-relay-status'
import { Button } from '../../ui/button'

function relayStatusLabel(
  status: Exclude<MobileRelayStatus, 'offline'>,
  t: Translate = translate
): string {
  if (status === 'registered') {
    return t('auto.components.settings.MobilePairingConnectionOptions.ready', 'Ready')
  }
  if (status === 'connecting') {
    return t('auto.components.settings.MobilePairingConnectionOptions.connecting', 'Connecting')
  }
  if (status === 'standby') {
    return t('auto.components.settings.MobilePairingConnectionOptions.available', 'Available')
  }
  return t('auto.components.settings.MobilePairingConnectionOptions.reconnecting', 'Reconnecting')
}

function RelayStatusBadge({
  detail,
  mintFailure,
  mintRetrying,
  variant
}: {
  detail: MobileRelayStatusDetail
  mintFailure: MobileRelayMintFailure | null
  mintRetrying: boolean
  variant: 'compactOutline' | 'plain'
}): React.JSX.Element {
  const t = useTranslate()
  if (mintRetrying) {
    return (
      <Badge variant={variant}>
        {t('auto.components.settings.MobilePairingConnectionOptions.retrying', 'Retrying')}
      </Badge>
    )
  }
  if (mintFailure) {
    return (
      <RelayUnavailableBadge variant={variant} reason={relayMintFailureReason(mintFailure, t)} />
    )
  }
  if (detail.status === 'offline') {
    return <RelayUnavailableBadge variant={variant} reason={relayOfflineReason(detail, t)} />
  }
  return <Badge variant={variant}>{relayStatusLabel(detail.status, t)}</Badge>
}

type ConnectionChoice = 'orca-relay' | 'own-relay' | 'lan'
const CONNECTION_CHOICES: readonly ConnectionChoice[] = ['orca-relay', 'own-relay', 'lan']

export function MobilePairingConnectionOptions({
  value,
  onChange,
  compact = false,
  columns = false,
  relayMintFailure = null,
  relayMintRetrying = false,
  id
}: {
  value: MobilePairingConnectionMode
  onChange: (value: MobilePairingConnectionMode) => void
  compact?: boolean
  /** Side by side and frameless under a visible label, for the Orca Mobile page. */
  columns?: boolean
  /** Shows Unavailable on the Relay row (mint failed; no QR). */
  relayMintFailure?: MobileRelayMintFailure | null
  relayMintRetrying?: boolean
  id?: string
}): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const relayBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  const relayStatus = useMobileRelayStatus()
  const labelId = useId()
  const signedIn = authStatus?.state === 'connected'
  const reconnectRequired = authStatus?.state === 'reconnect-required'
  // Unconfigured builds have no Relay sign-in endpoint; mark unavailable instead of offering a dead CTA.
  const configured = authStatus?.configured !== false
  const server = useCustomRelayServer({ connectionMode: value, onConnectionModeChange: onChange })
  const customOnly = hasMygo()
  const environmentManaged = customOnly && server.environmentOverrides
  const ownActive = server.active || environmentManaged
  // Picking "Your own relay" only reveals its fields; nothing switches until the user applies.
  const [ownDraftOpen, setOwnDraftOpen] = useState(false)
  const showOwnDraft =
    !environmentManaged &&
    (ownDraftOpen || (customOnly && !ownActive && !relayBlocked)) &&
    !server.managedPinned
  const choice: ConnectionChoice = showOwnDraft
    ? 'own-relay'
    : value === 'local-only'
      ? 'lan'
      : ownActive
        ? 'own-relay'
        : 'orca-relay'
  // Relay status belongs to whichever relay server is active, and only while a relay is selected.
  const statusRow: 'orca-relay' | 'own-relay' | null =
    value === 'automatic' && !showOwnDraft ? (ownActive ? 'own-relay' : 'orca-relay') : null
  const needsSignIn = statusRow !== null && !signedIn && configured && !relayBlocked
  // Availability is a property of the active server, not of the current selection.
  const relayUnavailable = !signedIn && !configured
  const choiceDisabled: Record<ConnectionChoice, boolean> = {
    // A team block turns off the relay service whichever server is active.
    'orca-relay':
      customOnly || relayMintRetrying || relayBlocked || (relayUnavailable && !ownActive),
    // Stays selectable when unconfigured so invalid saved settings can be fixed.
    'own-relay': relayMintRetrying || relayBlocked || server.managedPinned || environmentManaged,
    lan: customOnly
  }
  const focusableChoice = choiceDisabled[choice]
    ? (CONNECTION_CHOICES.find((candidate) => !choiceDisabled[candidate]) ?? choice)
    : choice
  const optionRefs = useRef<Record<ConnectionChoice, HTMLDivElement | null>>({
    'orca-relay': null,
    'own-relay': null,
    lan: null
  })

  const openServerSettings = (): void => {
    appStoreActions.openSettingsTarget({ pane: 'mobile', repoId: null })
    appStoreActions.openSettingsPage()
  }

  const select = (next: ConnectionChoice): void => {
    if (next === 'lan') {
      setOwnDraftOpen(false)
      onChange('local-only')
    } else if (next === 'orca-relay') {
      setOwnDraftOpen(false)
      if (ownActive) {
        // Leaving a custom server signs out, so it needs the same confirmation as switching to one.
        server.requestSwitchToOrcaRelay()
      } else {
        onChange('automatic')
      }
    } else if (ownActive) {
      setOwnDraftOpen(false)
      onChange('automatic')
    } else if (compact) {
      // The setup form is too large for the Mobile page; the Settings pane hosts it.
      openServerSettings()
    } else {
      setOwnDraftOpen(true)
    }
  }

  // Wrap/focus radio arrow navigation, but leave nested Sign in controls’ arrows untouched.
  const handleArrowKeys = (event: React.KeyboardEvent): void => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      return
    }
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.closest('[role="radio"]')) {
      return
    }
    const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
    const from = CONNECTION_CHOICES.find((candidate) => optionRefs.current[candidate] === target)
    let index = CONNECTION_CHOICES.indexOf(from ?? choice)
    let next: ConnectionChoice | null = null
    for (let tried = 0; tried < CONNECTION_CHOICES.length && next === null; tried += 1) {
      index = (index + step + CONNECTION_CHOICES.length) % CONNECTION_CHOICES.length
      const candidate = CONNECTION_CHOICES[index]
      next = candidate !== from && !choiceDisabled[candidate] ? candidate : null
    }
    if (next === null) {
      return
    }
    event.preventDefault()
    // Arrows only move focus onto a choice that would open a dialog or leave the page; Space/Enter selects it.
    const selectsWithSideEffect =
      (next === 'orca-relay' && ownActive) || (next === 'own-relay' && compact && !ownActive)
    if (!selectsWithSideEffect) {
      select(next)
    }
    optionRefs.current[next]?.focus()
  }

  const relayCell = relayCellLabel(relayStatus.cellUrl)
  const badgeVariant = columns ? 'plain' : 'compactOutline'
  const relayReach =
    columns && signedIn
      ? t(
          'auto.components.settings.MobilePairingConnectionOptions.signedInDescription',
          'Phone can be on cellular or any Wi‑Fi.'
        )
      : t(
          'auto.components.settings.MobilePairingConnectionOptions.anywhereDescription',
          'Phone can be on cellular or any Wi‑Fi. Sign-in required for Relay only.'
        )
  const relayDescription = relayBlocked
    ? t('settings.mobile.teamDisabledRelay', 'Orca Relay is turned off by your team. Use LAN.')
    : relayUnavailable && !ownActive
      ? t(
          'auto.components.settings.MobilePairingConnectionOptions.relayUnavailable',
          'Orca Relay isn’t available in this build. Use LAN.'
        )
      : relayReach
  const groupLabel = t(
    'auto.components.settings.MobilePairingConnectionOptions.pathGroup',
    'How the phone reaches this computer'
  )

  useOrcaProfileAuthStatusRefresh()

  const relayBadge = (row: 'orca-relay' | 'own-relay'): React.ReactNode => {
    if (relayBlocked || (relayUnavailable && (row === 'own-relay') === ownActive)) {
      return <RelayUnavailableBadge variant={badgeVariant} />
    }
    if (
      signedIn &&
      statusRow === row &&
      (!customOnly || relayMintFailure !== null || relayMintRetrying)
    ) {
      return (
        <RelayStatusBadge
          detail={relayStatus}
          mintFailure={relayMintFailure}
          mintRetrying={relayMintRetrying}
          variant={badgeVariant}
        />
      )
    }
    return null
  }

  // Sign-in, clock-skew and cell lines sit under the relay row whose server is active.
  const relayStatusPanels = (row: 'orca-relay' | 'own-relay'): React.ReactNode =>
    statusRow !== row ? null : (
      <>
        {needsSignIn ? (
          <MobileRelaySignInPanel
            reconnectRequired={reconnectRequired}
            ownServer={row === 'own-relay'}
            className={
              columns
                ? 'order-last col-span-full border-0 bg-transparent p-0 [&>:first-child]:min-w-[min(12rem,100%)] [&>button]:h-auto [&>button]:min-h-8 [&>button]:max-w-full [&>button]:whitespace-normal'
                : undefined
            }
          />
        ) : null}
        {signedIn && relayMintFailure === null && relayStatus.clockOffsetMs !== undefined ? (
          <p
            className={cn(
              'text-xs text-destructive',
              columns ? 'order-last col-span-full' : 'border-t border-border/60 px-3 py-2'
            )}
            role="alert"
          >
            {relayClockSkewMessage(relayStatus.clockOffsetMs, t)}
          </p>
        ) : null}
        {!columns && relayCell ? (
          <RelayCellLine cell={relayCell} className="border-t border-border/60 py-2 pl-10 pr-3" />
        ) : null}
      </>
    )

  const ownRelayHost = server.saved ? relayCellLabel(server.saved.relayDirectorUrl) : null
  const ownRelayDescription = relayBlocked
    ? customOnly
      ? t('settings.customRelay.relayBlocked', 'Your team has disabled Relay.')
      : t(
          'auto.components.settings.MobilePairingConnectionOptions.ownRelayTeamDisabled',
          'Relays are turned off by your team. Use LAN.'
        )
    : environmentManaged
      ? configured
        ? t(
            'settings.customRelay.environmentOwned',
            'The sign-in server and relay are set by environment variables.'
          )
        : t(
            'settings.customRelay.environmentInvalid',
            'Check the server URLs and client ID in the environment variables, then restart the app.'
          )
      : server.managedPinned
        ? t('plugins.catalog.managedByTeam', 'Managed by your team')
        : compact && !ownActive
          ? t(
              'auto.components.settings.MobilePairingConnectionOptions.ownRelaySetup',
              'Set up a relay and sign-in service you run in Settings.'
            )
          : relayUnavailable && ownActive
            ? t(
                'auto.components.settings.MobilePairingConnectionOptions.ownRelayUnavailable',
                'The saved server settings are invalid. Update them below.'
              )
            : t(
                'auto.components.settings.MobilePairingConnectionOptions.ownRelayDescription',
                'Use a relay and sign-in service you run. Phone can be on cellular or any Wi‑Fi.'
              )

  return (
    <div
      id={id}
      className={columns ? 'flex flex-col gap-3' : cn('space-y-2', compact && 'space-y-1.5')}
    >
      {columns ? (
        <p id={labelId} className="m-0 text-xs font-medium text-foreground">
          {groupLabel}
        </p>
      ) : null}
      <div
        role="radiogroup"
        aria-label={columns ? undefined : groupLabel}
        aria-labelledby={columns ? labelId : undefined}
        onKeyDown={handleArrowKeys}
        className={
          columns
            ? 'grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-x-8 gap-y-4'
            : 'overflow-hidden rounded-md border border-border'
        }
      >
        {!customOnly ? (
          <>
            <MobilePairingPathOption
              selected={choice === 'orca-relay'}
              tabIndex={focusableChoice === 'orca-relay' ? 0 : -1}
              disabled={choiceDisabled['orca-relay']}
              plain={columns}
              positionInSet={1}
              setSize={3}
              optionRef={(el) => {
                optionRefs.current['orca-relay'] = el
              }}
              onSelect={() => select('orca-relay')}
              title={t(
                'auto.components.settings.MobilePairingConnectionOptions.anywhereTitle',
                'Orca Relay'
              )}
              description={relayDescription}
              trailing={relayBadge('orca-relay')}
            />
            {relayStatusPanels('orca-relay')}
            {columns ? null : <div className="border-t border-border" />}
          </>
        ) : null}
        <MobilePairingPathOption
          selected={choice === 'own-relay'}
          tabIndex={focusableChoice === 'own-relay' ? 0 : -1}
          disabled={choiceDisabled['own-relay']}
          plain={columns}
          positionInSet={customOnly ? 1 : 2}
          setSize={customOnly ? 1 : 3}
          optionRef={(el) => {
            optionRefs.current['own-relay'] = el
          }}
          onSelect={() => select('own-relay')}
          title={t(
            'auto.components.settings.MobilePairingConnectionOptions.ownRelayTitle',
            'Your own relay'
          )}
          description={ownRelayDescription}
          trailing={relayBadge('own-relay')}
        />
        {relayStatusPanels('own-relay')}
        {compact && choice === 'own-relay' && server.active ? (
          <div
            className="flex items-center justify-between gap-3 border-t border-border/60 py-2 pl-10 pr-3"
            data-testid="own-relay-server-line"
          >
            <p className="min-w-0 truncate text-xs text-muted-foreground">
              {t(
                'auto.components.settings.MobilePairingConnectionOptions.ownRelayServer',
                'Server'
              )}
              {ownRelayHost ? `: ${ownRelayHost}` : ''}
            </p>
            <Button
              variant="link"
              size="inlineText"
              className="shrink-0"
              onClick={openServerSettings}
            >
              {t(
                'auto.components.settings.MobilePairingConnectionOptions.ownRelayServerSettings',
                'Server settings'
              )}
            </Button>
          </div>
        ) : null}
        {!compact && choice === 'own-relay' && !environmentManaged ? (
          <div className={columns ? 'col-span-full' : undefined}>
            <MobileCustomRelayFields
              server={server}
              onApply={() => {
                if (server.valid) {
                  server.requestSwitch(server.valid)
                }
              }}
            />
          </div>
        ) : null}
        {!customOnly ? (
          <>
            {columns ? null : <div className="border-t border-border" />}
            <MobilePairingPathOption
              selected={choice === 'lan'}
              tabIndex={focusableChoice === 'lan' ? 0 : -1}
              plain={columns}
              positionInSet={3}
              setSize={3}
              optionRef={(el) => {
                optionRefs.current.lan = el
              }}
              onSelect={() => select('lan')}
              title={t('auto.components.settings.MobilePairingConnectionOptions.localTitle', 'LAN')}
              description={t(
                'auto.components.settings.MobilePairingConnectionOptions.localDescription',
                'Phone must be on this Wi‑Fi or connected through Tailscale. No account needed.'
              )}
            />
          </>
        ) : null}
      </div>
      <MobileRelayServerSwitchDialog
        open={server.pending !== null}
        busy={server.busy === 'save'}
        error={server.error}
        onConfirm={() =>
          void server.confirmSwitch().then((switched) => {
            if (switched) {
              setOwnDraftOpen(false)
            }
          })
        }
        onCancel={() => {
          if (server.busy === 'save') {
            return
          }
          server.cancelSwitch()
          // Cancelling the first switch to a custom server returns to the choice that was in effect.
          if (!ownActive) {
            setOwnDraftOpen(false)
          }
        }}
      />
    </div>
  )
}
