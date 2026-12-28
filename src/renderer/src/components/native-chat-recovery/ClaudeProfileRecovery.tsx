import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogHeader,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { toast } from 'sonner'
import {
  parseClaudeRoute,
  isDesktopClaudeHost,
  editProfile,
  readDesktopClaudePages,
  readProfiles,
  type ClaudeProfile
} from '@/runtime/native-chat/host-capabilities/claude-profile-management'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type BrokenRoute = Pick<ClaudeProfile, 'id' | 'routeRevision'> & {
  sessionId: string
  reason: string
  route?: ClaudeProfile['route']
}
function routeLabel(profile: Pick<BrokenRoute, 'route' | 'routeRevision'>) {
  const route = parseClaudeRoute(profile.route)
  return `v${profile.routeRevision} · ${
    route
      ? Object.entries(route)
          .map(([key, value]) => `${key}: ${value}`)
          .join(' · ')
      : translate('web.mygo.claude.previousGatewayUnavailable', 'Previous gateway unavailable')
  }`
}
function RecoveryDialog({
  previous,
  profiles,
  finish
}: {
  previous: BrokenRoute
  profiles: ClaudeProfile[]
  finish: (p?: ClaudeProfile) => void
}) {
  const t = useTranslate()
  const [selected, select] = useState<ClaudeProfile>()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          finish()
        }
      }}
    >
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('web.mygo.claude.confirmRouteChange', 'Confirm Claude route change')}
          </DialogTitle>
          <DialogDescription>
            {previous.reason}{' '}
            {t(
              'web.mygo.claude.rebindWarning',
              'Restarting chat {{sessionId}} may send its entire history and attachments to a different gateway. Claude CLI handles authentication. Only continue if you trust that destination.',
              { sessionId: previous.sessionId }
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 break-all text-sm">
          <p>
            {t('web.mygo.claude.previousPrefix', 'Previous')} · {previous.id} ·{' '}
            {routeLabel(previous)}
          </p>
          {profiles.length === 0 && (
            <p>
              {t(
                'web.mygo.claude.configureEnabledFirst',
                'Configure an enabled profile in Advanced settings first.'
              )}
            </p>
          )}
          {profiles.map((p) => (
            <Button
              className="h-auto w-full justify-start whitespace-normal text-left"
              variant={selected === p ? 'secondary' : 'outline'}
              aria-pressed={selected === p}
              key={p.id}
              onClick={() => select(p)}
            >
              {p.name} · {routeLabel(p)}
            </Button>
          ))}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => finish()}>
            {t('web.mygo.cancel', 'Cancel')}
          </Button>
          <Button disabled={!selected} onClick={() => finish(selected)}>
            {t('web.mygo.claude.rebindAndContinue', 'Rebind and continue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
function choose(previous: BrokenRoute, profiles: ClaudeProfile[]) {
  return new Promise<ClaudeProfile | undefined>((resolve) => {
    const root = createRoot(document.createElement('div'))
    root.render(
      <RecoveryDialog
        previous={previous}
        profiles={profiles}
        finish={(p) => {
          root.unmount()
          resolve(p)
        }}
      />
    )
  })
}
function* recoverySelections(ids: readonly string[]) {
  // Go escapes HTML in the outer request. Leave room for six bytes per input byte and the cursor.
  const encoder = new TextEncoder()
  let batch: string[] = []
  let bytes = 0
  for (const id of ids) {
    const size = encoder.encode(JSON.stringify(id)).length + 1
    if (batch.length && (batch.length === 512 || bytes + size > 8192)) {
      yield batch
      batch = []
      bytes = 0
    }
    batch.push(id)
    bytes += size
  }
  if (batch.length) {
    yield batch
  }
}

export async function recoverClaudeRoutes(
  target: RuntimeClientTarget,
  ids: readonly string[],
  current: () => boolean
) {
  const skipped = new Set<string>()
  if (target.kind !== 'environment' || !isDesktopClaudeHost(target.environmentId)) {
    return skipped
  }
  try {
    const invalid: BrokenRoute[] = []
    for (const selection of recoverySelections(ids)) {
      if (!current()) {
        return skipped
      }
      invalid.push(...(await readDesktopClaudePages<BrokenRoute>(selection)))
    }
    if (!invalid.length || !current()) {
      return skipped
    }
    const profiles = (await readProfiles(target.environmentId)).filter(
      (p) => p.enabled && p.configured
    )
    for (const previous of invalid) {
      if (!current()) {
        break
      }
      const profile = await choose(previous, profiles)
      if (!current()) {
        break
      }
      if (!profile) {
        skipped.add(previous.sessionId)
        continue
      }
      try {
        await editProfile(target.environmentId, {
          op: 'bind',
          target: 'chat',
          targetId: previous.sessionId,
          id: profile.id,
          routeRevision: profile.routeRevision,
          confirm: true
        })
      } catch (error) {
        if ((error instanceof Error ? error.message : error) !== 'desktop change cancelled') {
          throw error
        }
        skipped.add(previous.sessionId)
      }
    }
    return skipped
  } catch (error) {
    if (current()) {
      toast.error(translate('web.mygo.claude.recoveryFailed', 'Claude route recovery failed'), {
        description: error instanceof Error ? error.message : String(error)
      })
    }
    throw error
  }
}
