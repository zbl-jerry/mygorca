import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { useEffect, useState } from 'react'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { useManualRefreshFeedback } from './use-manual-refresh-feedback'
import { Button } from '@/components/ui/button'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { useTranslate } from '@/i18n/use-translate'
import { selfHosted } from '@/lib/self-hosted'
import {
  editProfile,
  type ClaudeProfileCommand,
  isDesktopClaudeHost,
  readProfiles,
  type ClaudeProfile
} from '@/runtime/native-chat/host-capabilities/claude-profile-management'
import {
  ClaudeProfileEditorDialog,
  type ClaudeProfileEditorState
} from './ClaudeProfileEditorDialog'

type Editor = ClaudeProfileEditorState
export function ClaudeProfilesSection() {
  const t = useTranslate()
  const hosts = useAppStoreKey('runtimeEnvironments')
  const active = useAppStoreKey('settings', (s) => s?.activeRuntimeEnvironmentId)
  const local = getActiveWebEnvironmentOrNull()?.id
  const [choice, choose] = useState<string>()
  const host = choice ?? (active === 'active' ? local : active) ?? local
  if (!selfHosted || !host) {
    return null
  }
  const otherHosts = hosts.filter((h) => h.id !== local)
  const showHostSelect =
    (local ? 1 : 0) + otherHosts.length > 1 || (Boolean(local) && host !== local)
  return (
    <SettingsGroup
      title={t('web.mygo.claudeProfilesTitle', 'Claude Code profiles')}
      bodyClassName="space-y-3 py-3"
    >
      {showHostSelect && (
        <Select value={host} onValueChange={choose}>
          <SelectTrigger aria-label={t('web.mygo.claude.hostLabel', 'Claude execution host')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {local && (
              <SelectItem value={local}>{t('web.mygo.servingHost', 'Connected server')}</SelectItem>
            )}
            {otherHosts.map((h) => (
              <SelectItem key={h.id} value={h.id}>
                {h.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <HostProfiles key={host} host={host} />
    </SettingsGroup>
  )
}
function HostProfiles({ host }: { host: string }) {
  const t = useTranslate()
  const writable = isDesktopClaudeHost(host)
  const [profiles, setProfiles] = useState<ClaudeProfile[]>()
  const [editor, setEditor] = useState<Editor>()
  const [errorKey, setErrorKey] = useState<'read' | 'apply' | null>(null)
  const [loading, setLoading] = useState(true)
  const { begin, finish, pending, feedback } = useManualRefreshFeedback()
  const [submitting, setSubmitting] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const busy = loading || submitting || pending
  const actionLabels: Record<Editor['action'], string> = {
    New: t('web.mygo.claude.newProfile', 'New profile'),
    Edit: t('web.mygo.claude.edit', 'Edit'),
    Copy: t('web.mygo.claude.copy', 'Copy'),
    Delete: t('web.mygo.claude.delete', 'Delete')
  }
  useEffect(() => {
    let active = true
    setLoading(true)
    setErrorKey(null)
    void withTimeout(readProfiles(host), 30_000, null).then((items) => {
      if (!active) {
        return
      }
      const success = Array.isArray(items)
      if (success) {
        setProfiles(items)
      } else {
        setErrorKey('read')
      }
      setLoading(false)
      finish(success)
    })
    return () => {
      active = false
    }
  }, [host, refresh, finish])
  async function apply(command: ClaudeProfileCommand) {
    if (submitting) {
      return
    }
    setSubmitting(true)
    setErrorKey(null)
    try {
      await editProfile(host, command)
      setEditor(undefined)
      setRefresh((n) => n + 1)
    } catch {
      setErrorKey('apply')
    } finally {
      setSubmitting(false)
    }
  }
  const errorText =
    errorKey === 'read'
      ? t('web.mygo.claude.readError', 'Could not read Claude profiles on this host.')
      : errorKey === 'apply'
        ? t(
            'web.mygo.claude.applyError',
            'Change cancelled or refused. Check the gateway and host connection.'
          )
        : ''
  const notice = errorText && (
    <p role="alert" className="text-sm text-destructive">
      {errorText}
    </p>
  )
  return (
    <section className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">
          {writable ? t('web.mygo.claude.thisDesktop', 'This desktop') : host}
        </h3>
        <Button
          variant="outline"
          size="xs"
          disabled={busy}
          aria-busy={pending}
          onClick={() => {
            begin()
            setRefresh((n) => n + 1)
          }}
        >
          {t('web.mygo.claude.refresh', 'Refresh')}
        </Button>
        {feedback}
        {writable && (
          <Button size="xs" disabled={busy} onClick={() => setEditor({ action: 'New' })}>
            {t('web.mygo.claude.newProfile', 'New profile')}
          </Button>
        )}
      </div>
      <p className="text-muted-foreground">
        {t(
          'web.mygo.claude.authHint',
          'Claude CLI handles authentication. Use only trusted gateways. New profiles store no secrets.'
        )}
      </p>
      {!writable && (
        <p className="text-muted-foreground">
          {t(
            'web.mygo.claude.readOnlyPrefix',
            'Read only. Changes require local desktop approval. On this host use'
          )}{' '}
          <code>orcad --claude-profiles</code>{' '}
          {t('web.mygo.claude.readOnlySuffix', 'with JSON on stdin.')}
        </p>
      )}
      {!editor && notice}
      {profiles?.length === 0 && <p>{t('web.mygo.claude.empty', 'No profiles configured.')}</p>}
      {profiles?.map((p, index) => {
        const ready = p.configured && p.enabled
        const jobs = p.references.filter((key) => key.startsWith('automation:')).length
        const sessions = p.references.filter((key) => /^(chat|terminal):/.test(key)).length
        return (
          <div key={p.id} className="space-y-2 rounded-md border p-3 break-all">
            <div className="font-medium">
              {p.name} ·{' '}
              {!p.configured
                ? t(
                    'web.mygo.claude.unavailable',
                    'Cannot launch. Copy the gateway and models into a new profile.'
                  )
                : p.enabled
                  ? t('web.mygo.claude.enabled', 'Enabled')
                  : t('web.mygo.claude.disabled', 'Disabled')}
              {p.isDefault ? ` · ${t('web.mygo.claude.defaultBadge', 'Default')}` : ''}
            </div>
            {Object.entries(p.route).map(([key, value]) => (
              <div key={key} className="text-xs text-muted-foreground">
                {key}: {value}
              </div>
            ))}
            <p>
              {t(
                'web.mygo.claude.usageCounts',
                '{{sessions}} sessions · {{jobs}} automations · {{running}} running',
                { sessions, jobs, running: p.running.length }
              )}
            </p>
            {p.running.length > 0 && (
              <p>
                {t(
                  'web.mygo.claude.runningHint',
                  'Disabling does not stop these sessions: {{list}}',
                  { list: p.running.join(', ') }
                )}
              </p>
            )}
            {writable && (
              <fieldset disabled={busy} className="flex flex-wrap gap-2">
                {(['Edit', 'Copy', 'Delete'] as const).map((label) => (
                  <Button
                    size="xs"
                    variant="outline"
                    key={label}
                    disabled={label === 'Edit' && !p.configured}
                    onClick={() => {
                      setErrorKey(null)
                      setEditor({ action: label, profile: p })
                    }}
                  >
                    {actionLabels[label]}
                  </Button>
                ))}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!ready && !p.isDefault}
                  onClick={() =>
                    void apply({
                      op: 'default',
                      id: p.isDefault ? null : p.id,
                      routeRevision: p.routeRevision
                    })
                  }
                >
                  {p.isDefault
                    ? t('web.mygo.claude.clearDefault', 'Clear default')
                    : t('web.mygo.claude.makeDefault', 'Make default')}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!p.configured}
                  onClick={() => void apply({ op: 'update', id: p.id, enabled: !p.enabled })}
                >
                  {p.enabled
                    ? t('web.mygo.claude.disable', 'Disable')
                    : t('web.mygo.claude.enable', 'Enable')}
                </Button>
                {[-1, 1].map((delta) => (
                  <Button
                    variant="ghost"
                    size="xs"
                    key={delta}
                    disabled={!p.configured || !profiles[index + delta]}
                    onClick={() => void apply({ op: 'update', id: p.id, order: index + delta })}
                  >
                    {delta < 0
                      ? t('web.mygo.claude.moveUp', 'Move up')
                      : t('web.mygo.claude.moveDown', 'Move down')}
                  </Button>
                ))}
              </fieldset>
            )}
          </div>
        )
      })}
      {editor && (
        <ClaudeProfileEditorDialog
          editor={editor}
          actionLabels={actionLabels}
          busy={busy}
          notice={notice}
          onClose={() => {
            setEditor(undefined)
            setErrorKey(null)
          }}
          onApply={apply}
        />
      )}
    </section>
  )
}
