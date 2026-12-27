import { useCallback, useEffect, useRef, useState } from 'react'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { hasMygo, invokeMygo } from '@/web/preload-api/mygo'

export function WebHostProxySettings({ environmentId }: { environmentId: string | null }) {
  const t = useTranslate()
  const [local, setLocal] = useState(false)
  const [host, setHost] = useState('')
  const [status, setStatus] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState('')
  const address = useRef<HTMLInputElement>(null)
  const bypass = useRef<HTMLInputElement>(null)
  const revision = useRef<symbol | null>(null)
  // A status outage disables writes without cancelling a test on the same native host.
  const nativeTarget = useRef<{ id: string } | null>(null)
  const refresh = useCallback(async () => {
    const current = Symbol()
    revision.current = current
    try {
      const primary = await window.api.runtimeEnvironments.resolve({ selector: 'active' })
      const selected = environmentId
        ? await window.api.runtimeEnvironments.resolve({ selector: environmentId })
        : primary
      if (environmentId && selected.id !== environmentId) {
        throw new Error('Unknown host')
      }
      if (current !== revision.current) {
        return
      }
      const native = hasMygo() && selected.id === primary.id
      const nextTarget = native ? selected.id : undefined
      if (nativeTarget.current?.id !== nextTarget) {
        nativeTarget.current = native ? { id: selected.id } : null
        setBusy(false)
        setLocal(false)
        setResult('')
        setError('')
        setTarget('')
      }
      const response = await window.api.runtime.call({
        method: 'settings.proxyStatus',
        executionHost: selected.id === primary.id ? 'local' : toRuntimeExecutionHostId(selected.id)
      })
      if (!response.ok || typeof response.result !== 'string') {
        throw new Error('Unavailable')
      }
      if (current === revision.current) {
        setHost(native ? t('web.mygo.thisMac', 'This Mac') : selected.name)
        setLocal(native)
        setStatus(response.result)
      }
    } catch {
      if (current === revision.current) {
        setLocal(false)
        setHost('')
        setStatus(
          t(
            'web.mygo.proxy.readError',
            'Error: Cannot read proxy status. Check the host connection and version.'
          )
        )
      }
    }
  }, [environmentId, t])
  useEffect(() => {
    void refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('mygorca-resumed', refresh)
    window.addEventListener('mygorca-proxy-changed', refresh)
    return () => {
      revision.current = null
      nativeTarget.current = null
      window.removeEventListener('online', refresh)
      window.removeEventListener('mygorca-resumed', refresh)
      window.removeEventListener('mygorca-proxy-changed', refresh)
    }
  }, [refresh])

  async function run(
    op: 'settings.proxy' | 'settings.proxyManual' | 'settings.proxyTest',
    arg: string
  ) {
    const current = nativeTarget.current
    if (!local || current === null || busy) {
      return
    }
    setBusy(true)
    setError('')
    setResult('')
    try {
      const reply = await invokeMygo<string>(op, arg)
      if (op !== 'settings.proxyTest') {
        window.dispatchEvent(new Event('mygorca-proxy-saved'))
      }
      if (current !== nativeTarget.current) {
        return
      }
      if (op === 'settings.proxyTest') {
        setResult(reply)
      }
      await refresh()
    } catch {
      if (current !== nativeTarget.current) {
        return
      }
      setError(
        t(
          'web.mygo.proxy.requestError',
          'Request cancelled or rejected. Check the address, host secret storage and native confirmation.'
        )
      )
    } finally {
      if (current === nativeTarget.current) {
        setBusy(false)
      }
    }
  }

  return (
    <div className="space-y-3 text-settings-detail">
      <Label>
        {t('web.mygo.proxy.httpProxy', 'HTTP proxy')}
        {host && ` · ${host}`}
      </Label>
      <p
        role="status"
        className={`whitespace-pre-wrap break-all font-mono text-xs ${status.includes('Error:') ? 'text-destructive' : 'text-muted-foreground'}`}
      >
        {status || t('web.mygo.proxy.reading', 'Reading proxy settings…')}
      </p>
      {status && !local && (
        <p className="text-muted-foreground">
          {t('web.mygo.proxy.readOnly', 'Read only. Change this host’s proxy on its own desktop.')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>
          {t('web.mygo.proxy.recheck', 'Recheck proxy')}
        </Button>
        {local && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run('settings.proxy', 'system')}
            >
              {t('web.mygo.proxy.useSystem', 'Recheck and use system proxy')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run('settings.proxy', 'manual')}
            >
              {t('web.mygo.proxy.useSavedManual', 'Use saved manual proxy')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run('settings.proxy', 'disabled')}
            >
              {t('web.mygo.proxy.disable', 'Disable proxy')}
            </Button>
          </>
        )}
      </div>
      {local && (
        <>
          <p className="text-muted-foreground">
            {t(
              'web.mygo.proxy.disableHint',
              'Disabling lasts until you select another mode. Shell scripts, CLI settings and VPNs may still affect routing.'
            )}
          </p>
          <Label htmlFor="settings-http-proxy-url">
            {t('web.mygo.proxy.manualUrlLabel', 'Manual HTTP or HTTPS proxy')}
          </Label>
          <Input
            id="settings-http-proxy-url"
            type="password"
            autoComplete="new-password"
            ref={address}
            maxLength={2048}
            disabled={busy}
            placeholder="https://user:password@proxy.example:8080"
          />
          <Label htmlFor="settings-http-proxy-bypass-rules">
            {t('web.mygo.proxy.bypassLabel', 'Bypass hosts (comma-separated)')}
          </Label>
          <Input
            id="settings-http-proxy-bypass-rules"
            ref={bypass}
            maxLength={4096}
            disabled={busy}
            placeholder=".example.com,internal.local"
          />
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              if (!address.current?.value.trim()) {
                setError(t('web.mygo.proxy.enterManualUrl', 'Enter a manual proxy URL.'))
                return
              }
              const input = `${address.current.value.trim()}\n${bypass.current?.value ?? ''}`
              address.current.value = ''
              void run('settings.proxyManual', input)
            }}
          >
            {t('web.mygo.proxy.saveManual', 'Save and use manual proxy')}
          </Button>
          <Label htmlFor="proxy-test-origin">
            {t('web.mygo.proxy.testOriginLabel', 'Test origin (HTTP or HTTPS, without a path)')}
          </Label>
          <div className="flex flex-wrap gap-2">
            <Input
              className="min-w-0 flex-1"
              id="proxy-test-origin"
              value={target}
              maxLength={2048}
              autoComplete="off"
              disabled={busy}
              onChange={(event) => setTarget(event.target.value)}
              placeholder="https://example.com"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !target.trim()}
              onClick={() => void run('settings.proxyTest', target.trim())}
            >
              {t('web.mygo.proxy.testConnection', 'Test connection')}
            </Button>
          </div>
          {busy && (
            <p role="status">
              {t('web.mygo.proxy.waiting', 'Waiting for confirmation or host response…')}
            </p>
          )}
          {result && (
            <p
              role="status"
              className={`whitespace-pre-wrap break-all font-mono text-xs ${/HTTP [123]\d\d$/.test(result) ? '' : 'text-destructive'}`}
            >
              {result}
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  )
}
