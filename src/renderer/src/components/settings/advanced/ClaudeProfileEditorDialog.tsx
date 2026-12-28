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
import {
  ROUTE_FIELDS,
  parseClaudeRoute,
  type ClaudeProfile,
  type ClaudeProfileCommand
} from '@/runtime/native-chat/host-capabilities/claude-profile-management'

export type ClaudeProfileEditorState =
  | { action: 'New'; profile?: never }
  | { action: 'Edit' | 'Copy' | 'Delete'; profile: ClaudeProfile }

export function ClaudeProfileEditorDialog({
  editor,
  actionLabels,
  busy,
  notice,
  onClose,
  onApply
}: {
  editor: ClaudeProfileEditorState
  actionLabels: Record<ClaudeProfileEditorState['action'], string>
  busy: boolean
  notice: React.ReactNode
  onClose: () => void
  onApply: (command: ClaudeProfileCommand) => Promise<void>
}) {
  const t = useTranslate()
  const selected = editor.profile
  const action = editor.action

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
              : t(
                  'web.mygo.claude.routeDesc',
                  'Claude CLI handles authentication. This profile skips user, project and local settings to protect the chosen route. Enter only a trusted gateway URL and model names, never secrets.'
                )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (action === 'Delete') {
              void onApply({ op: 'delete', id: editor.profile.id, confirm: true })
              return
            }
            const data = new FormData(event.currentTarget)
            const name = String(data.get('name') ?? '').trim()
            const route = parseClaudeRoute(
              Object.fromEntries(
                ROUTE_FIELDS.flatMap((key) => {
                  const value = String(data.get(key) ?? '').trim()
                  return value ? [[key, value]] : []
                })
              )
            )
            if (!route) {
              return
            }
            void onApply(
              action === 'Edit'
                ? { op: 'update', id: editor.profile.id, name, route }
                : { op: 'create', name, route }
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
          {action !== 'Delete' && (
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
          {action !== 'Delete' &&
            ROUTE_FIELDS.map((key) => (
              <label key={key} className="block text-xs">
                {key}
                <Input
                  name={key}
                  required={key === 'ANTHROPIC_BASE_URL'}
                  onChange={
                    key === 'ANTHROPIC_BASE_URL'
                      ? (event) => {
                          const input = event.currentTarget
                          input.setCustomValidity(
                            parseClaudeRoute({ ANTHROPIC_BASE_URL: input.value.trim() })
                              ? ''
                              : t(
                                  'web.mygo.claude.invalidGateway',
                                  'Use HTTPS or local HTTP without credentials, a query or a fragment.'
                                )
                          )
                        }
                      : undefined
                  }
                  type={key === 'ANTHROPIC_BASE_URL' ? 'url' : 'text'}
                  defaultValue={parseClaudeRoute(selected?.route)?.[key]}
                />
              </label>
            ))}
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
