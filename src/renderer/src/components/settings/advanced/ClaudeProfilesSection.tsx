import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { useTranslate } from '@/i18n/use-translate'
import { selfHosted } from '@/lib/self-hosted'
import {
  editProfile,
  isDesktopClaudeHost,
  readProfiles,
  type ClaudeProfile
} from '@/runtime/native-chat/host-capabilities/claude-profile-management'

const fields = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL'
]
type Editor = {
  action: 'New' | 'Edit' | 'Copy' | 'Rotate token' | 'Delete'
  profile?: ClaudeProfile
}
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
  return (
    <SettingsGroup
      title={t('web.mygo.claudeProfilesTitle', 'Claude Code profiles')}
      bodyClassName="space-y-3 py-3"
    >
      {hosts.length > 0 && (
        <Select value={host} onValueChange={choose}>
          <SelectTrigger aria-label="Claude execution host">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {local && <SelectItem value={local}>Connected server</SelectItem>}
            {hosts
              .filter((h) => h.id !== local)
              .map((h) => (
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
  const writable = isDesktopClaudeHost(host)
  const [profiles, setProfiles] = useState<ClaudeProfile[]>()
  const [editor, setEditor] = useState<Editor>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    void readProfiles(host)
      .then(
        (items) => {
          if (active) {
            setProfiles(items)
          }
        },
        () => {
          if (active) {
            setError('Could not read Claude profiles on this host.')
          }
        }
      )
      .finally(() => {
        if (active) {
          setBusy(false)
        }
      })
    return () => {
      active = false
    }
  }, [host, refresh])
  async function apply(command: unknown) {
    setBusy(true)
    setError('')
    try {
      await editProfile(host, command)
      setEditor(undefined)
      setRefresh((n) => n + 1)
    } catch {
      setBusy(false)
      setError('Change cancelled or refused. Check the gateway, credentials and host connection.')
    }
  }
  const selected = editor?.profile
  const action = editor?.action
  const full = action === 'New' || action === 'Edit'
  const notice = error && (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  )
  return (
    <section className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{writable ? 'This desktop' : host}</h3>
        <Button
          variant="outline"
          size="xs"
          disabled={busy}
          onClick={() => setRefresh((n) => n + 1)}
        >
          Refresh
        </Button>
        {writable && (
          <Button size="xs" disabled={busy} onClick={() => setEditor({ action: 'New' })}>
            New profile
          </Button>
        )}
      </div>
      {!writable && (
        <p className="text-muted-foreground">
          Read only. Changes require local desktop approval. On this host use{' '}
          <code>orcad --claude-profiles</code> with JSON on stdin.
        </p>
      )}
      {!editor && notice}
      {profiles?.length === 0 && <p>No profiles configured.</p>}
      {profiles?.map((p, index) => {
        const ready = p.configured && p.enabled
        const jobs = p.references.filter((key) => key.startsWith('automation:')).length
        const sessions = p.references.filter((key) => /^(chat|terminal):/.test(key)).length
        return (
          <div key={p.id} className="space-y-2 rounded-md border p-3 break-all">
            <div className="font-medium">
              {p.name} · {p.enabled ? 'Enabled' : 'Disabled'}
              {p.isDefault ? ' · Default' : ''} ·{' '}
              {p.configured ? 'Credential set' : 'No credential'}
            </div>
            {Object.entries(p.route).map(([key, value]) => (
              <div key={key} className="text-xs text-muted-foreground">
                {key}: {value}
              </div>
            ))}
            <p>
              {sessions} sessions · {jobs} automations · {p.running.length} running
            </p>
            {p.running.length > 0 && (
              <p>Disabling does not stop these sessions: {p.running.join(', ')}</p>
            )}
            {writable && (
              <fieldset disabled={busy} className="flex flex-wrap gap-2">
                {(['Edit', 'Copy', 'Rotate token', 'Delete'] as const).map((label) => (
                  <Button
                    size="xs"
                    variant="outline"
                    key={label}
                    onClick={() => {
                      setError('')
                      setEditor({ action: label, profile: p })
                    }}
                  >
                    {label}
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
                  {p.isDefault ? 'Clear default' : 'Make default'}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void apply({ op: 'update', id: p.id, enabled: !p.enabled })}
                >
                  {p.enabled ? 'Disable' : 'Enable'}
                </Button>
                {[-1, 1].map((delta) => (
                  <Button
                    variant="ghost"
                    size="xs"
                    key={delta}
                    disabled={!profiles[index + delta]}
                    onClick={() => void apply({ op: 'update', id: p.id, order: index + delta })}
                  >
                    {delta < 0 ? 'Move up' : 'Move down'}
                  </Button>
                ))}
              </fieldset>
            )}
          </div>
        )
      })}
      {editor && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setEditor(undefined)
              setError('')
            }
          }}
        >
          <DialogContent surface="security" scrollable>
            <DialogHeader>
              <DialogTitle>
                {action} · {selected?.name ?? 'Claude profile'}
              </DialogTitle>
              <DialogDescription>
                {action === 'Delete'
                  ? 'Bound sessions and automations will require reassignment. Running processes are not stopped.'
                  : action === 'Copy'
                    ? 'Only routing is copied. Set a new token separately.'
                    : 'Tokens are write-only. Changing gateways requires a new token and clears any profile proxy.'}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault()
                const data = new FormData(event.currentTarget)
                const name = String(data.get('name') ?? '').trim()
                const token = String(data.get('token') ?? '').trim()
                const id = selected?.id
                const route = Object.fromEntries(
                  fields.flatMap((key) => {
                    const value = String(data.get(key) ?? '').trim()
                    return value ? [[key, value]] : []
                  })
                )
                const changed =
                  selected && route.ANTHROPIC_BASE_URL !== selected.route.ANTHROPIC_BASE_URL
                if (full && changed && !token) {
                  setError('Enter a new token for the new gateway.')
                  return
                }
                void apply(
                  action === 'Delete'
                    ? { op: 'delete', id, confirm: true }
                    : action === 'Copy'
                      ? { op: 'copy', id, name }
                      : action === 'Rotate token'
                        ? { op: 'update', id, token }
                        : {
                            op: selected ? 'update' : 'create',
                            id,
                            name,
                            route,
                            token: token || undefined,
                            ...(changed ? { proxy: null } : {})
                          }
                )
              }}
            >
              {action === 'Delete' && (
                <div className="break-all">
                  <p>Default: {selected?.isDefault ? 'Yes — will be cleared' : 'No'}</p>
                  {selected?.references.map((key) => (
                    <p key={key}>{key}</p>
                  ))}
                </div>
              )}
              {(full || action === 'Copy') && (
                <label className="block">
                  Name
                  <Input
                    required
                    maxLength={100}
                    name="name"
                    defaultValue={action === 'Copy' ? `${selected?.name} copy` : selected?.name}
                  />
                </label>
              )}
              {full &&
                fields.map((key) => (
                  <label key={key} className="block text-xs">
                    {key}
                    <Input
                      name={key}
                      required={key === fields[0]}
                      type={key === fields[0] ? 'url' : 'text'}
                      defaultValue={selected?.route[key]}
                    />
                  </label>
                ))}
              {(full || action === 'Rotate token') && (
                <label className="block">
                  Token {action === 'Edit' ? '(leave blank to keep)' : ''}
                  <Input
                    type="password"
                    name="token"
                    autoComplete="new-password"
                    required={action !== 'Edit'}
                  />
                </label>
              )}
              {notice}
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditor(undefined)
                    setError('')
                  }}
                >
                  Cancel
                </Button>
                <Button
                  disabled={busy}
                  type="submit"
                  variant={action === 'Delete' ? 'destructive' : 'default'}
                >
                  {action === 'Delete' ? 'Confirm deletion' : 'Save'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
