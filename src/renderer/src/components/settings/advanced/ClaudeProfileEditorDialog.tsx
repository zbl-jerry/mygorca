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
  API_KEY_ENV_FIELDS,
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
                  'Each profile overrides the provider URL, model names, and API key through environment variables. The default ~/.claude profile, settings, and system Claude CLI stay in use, so no Claude login is needed.'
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
            const apiKey = String(data.get('apiKey') ?? '').trim()
            const apiKeyEnv = String(data.get('apiKeyEnv') ?? 'ANTHROPIC_AUTH_TOKEN') as
              | 'ANTHROPIC_AUTH_TOKEN'
              | 'ANTHROPIC_API_KEY'
            void onApply(
              action === 'Edit'
                ? {
                    op: 'update',
                    id: editor.profile.id,
                    name,
                    route,
                    apiKeyEnv,
                    ...(apiKey ? { apiKey } : {})
                  }
                : {
                    op: 'create',
                    name,
                    route,
                    apiKey,
                    apiKeyEnv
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
          {action !== 'Delete' && (
            <label className="block text-xs">
              {t('web.mygo.claude.apiKeyEnvLabel', 'API key environment variable')}
              <select
                name="apiKeyEnv"
                className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                defaultValue={selected?.apiKeyEnv ?? 'ANTHROPIC_AUTH_TOKEN'}
              >
                {API_KEY_ENV_FIELDS.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </label>
          )}
          {action !== 'Delete' && (
            <label className="block text-xs">
              {t('web.mygo.claude.apiKeyLabel', 'API key')}{' '}
              {action === 'Edit'
                ? t('web.mygo.claude.apiKeyKeepHint', '(leave blank to keep)')
                : ''}
              <Input
                type="password"
                name="apiKey"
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
