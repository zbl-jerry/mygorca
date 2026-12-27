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
import { useTranslate } from '@/i18n/use-translate'
import type { ClaudeProfile } from '@/runtime/native-chat/host-capabilities/claude-profile-management'

const ROUTE_FIELDS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL'
]

export type ClaudeProfileEditorState = {
  action: 'New' | 'Edit' | 'Copy' | 'Rotate token' | 'Delete'
  profile?: ClaudeProfile
}

export function ClaudeProfileEditorDialog({
  editor,
  actionLabels,
  busy,
  notice,
  onClose,
  onNewTokenRequired,
  onApply
}: {
  editor: ClaudeProfileEditorState
  actionLabels: Record<ClaudeProfileEditorState['action'], string>
  busy: boolean
  notice: React.ReactNode
  onClose: () => void
  onNewTokenRequired: () => void
  onApply: (command: unknown) => Promise<void>
}) {
  const t = useTranslate()
  const selected = editor.profile
  const action = editor.action
  const full = action === 'New' || action === 'Edit'

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {actionLabels[action]} ·{' '}
            {selected?.name ?? t('web.mygo.claude.profileFallback', 'Claude profile')}
          </DialogTitle>
          <DialogDescription>
            {action === 'Delete'
              ? t(
                  'web.mygo.claude.deleteDesc',
                  'Bound sessions and automations will require reassignment. Running processes are not stopped.'
                )
              : action === 'Copy'
                ? t(
                    'web.mygo.claude.copyDesc',
                    'Only routing is copied. Set a new token separately.'
                  )
                : t(
                    'web.mygo.claude.tokenDesc',
                    'Tokens are write-only. Changing gateways requires a new token and clears any profile proxy.'
                  )}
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
              ROUTE_FIELDS.flatMap((key) => {
                const value = String(data.get(key) ?? '').trim()
                return value ? [[key, value]] : []
              })
            )
            const changed =
              selected && route.ANTHROPIC_BASE_URL !== selected.route.ANTHROPIC_BASE_URL
            if (full && changed && !token) {
              onNewTokenRequired()
              return
            }
            void onApply(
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
              <p>
                {t('web.mygo.claude.defaultPrefix', 'Default:')}{' '}
                {selected?.isDefault
                  ? t('web.mygo.claude.defaultWillClear', 'Yes — will be cleared')
                  : t('web.mygo.claude.no', 'No')}
              </p>
              {selected?.references.map((key) => (
                <p key={key}>{key}</p>
              ))}
            </div>
          )}
          {(full || action === 'Copy') && (
            <label className="block">
              {t('web.mygo.claude.nameLabel', 'Name')}
              <Input
                required
                maxLength={100}
                name="name"
                defaultValue={
                  action === 'Copy'
                    ? t('web.mygo.claude.copySuffix', '{{name}} copy', {
                        name: selected?.name ?? ''
                      }).slice(0, 100)
                    : selected?.name
                }
              />
            </label>
          )}
          {full &&
            ROUTE_FIELDS.map((key) => (
              <label key={key} className="block text-xs">
                {key}
                <Input
                  name={key}
                  required={key === ROUTE_FIELDS[0]}
                  type={key === ROUTE_FIELDS[0] ? 'url' : 'text'}
                  defaultValue={selected?.route[key]}
                />
              </label>
            ))}
          {(full || action === 'Rotate token') && (
            <label className="block">
              {t('web.mygo.claude.tokenLabel', 'Token')}{' '}
              {action === 'Edit' ? t('web.mygo.claude.tokenKeepHint', '(leave blank to keep)') : ''}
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
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              {t('web.mygo.cancel', 'Cancel')}
            </Button>
            <Button
              disabled={busy}
              type="submit"
              variant={action === 'Delete' ? 'destructive' : 'default'}
            >
              {action === 'Delete'
                ? t('web.mygo.claude.confirmDeletion', 'Confirm deletion')
                : t('web.mygo.claude.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
