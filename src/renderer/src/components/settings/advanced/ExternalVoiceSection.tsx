import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { useManualRefreshFeedback } from './use-manual-refresh-feedback'
import { useExternalVoice } from '@/components/native-chat/composer/editor/use-external-voice'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { runWithFinally } from '@/lib/run-with-finally'
import { useTranslate } from '@/i18n/use-translate'
import { invokeMygo } from '@/web/preload-api/mygo'
import {
  SettingsRow,
  SettingsSwitchRow,
  SettingsSegmentedControl
} from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type VoiceConfig = { enabled: boolean; shortcut: string; mode: 'tap' | 'double-tap' | 'hold' }
const presets = ['Fn', 'Right Option', 'Option+Space', 'Cmd+Shift+V', 'Ctrl+Shift+Space']

function recordedShortcut(event: KeyboardEvent<HTMLInputElement>): string | undefined {
  const { code, ctrlKey, shiftKey, altKey, metaKey } = event
  const modifier = /^(Control|Shift|Alt|Meta)(Left|Right)$/.exec(code)
  if (modifier) {
    return `${modifier[2] === 'Right' ? 'Right ' : ''}${modifier[1].replace('Alt', 'Option').replace('Meta', 'Cmd')}`
  }
  if (!ctrlKey && !altKey && !metaKey && !shiftKey) {
    return undefined
  }
  return [
    ctrlKey && 'Ctrl',
    shiftKey && 'Shift',
    altKey && 'Option',
    metaKey && 'Cmd',
    code.replace(/^(Key|Digit)/, '')
  ]
    .filter(Boolean)
    .join('+')
}

function VoiceTest({ disabled }: { disabled: boolean }) {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const voice = useExternalVoice(input, disabled)
  const label = t('web.mygo.voiceTest', 'Test shortcut')
  return (
    <SettingsRow
      label={label}
      description={t(
        'web.mygo.voiceTestHint',
        'Test the saved shortcut here. Hold the button for hold mode.'
      )}
      control={
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <Input
            className="w-40"
            ref={input}
            aria-label={t('web.mygo.voiceSample', 'Voice test input')}
          />
          <Button
            variant="outline"
            size="sm"
            className="touch-none"
            disabled={voice.dictationDisabled}
            onPointerDown={(event) => {
              if (voice.isDictationHoldMode && event.button === 0) {
                event.preventDefault()
                event.currentTarget.setPointerCapture(event.pointerId)
                voice.startHoldDictation()
              }
            }}
            onLostPointerCapture={voice.stopHoldDictation}
            onPointerUp={voice.stopHoldDictation}
            onPointerCancel={voice.stopHoldDictation}
            onClick={(event) => {
              if (!voice.isDictationHoldMode) {
                voice.toggleDictation()
              } else if (event.detail === 0) {
                voice.startHoldDictation()
                window.setTimeout(voice.stopHoldDictation, 1000)
              }
            }}
          >
            {voice.isDictating ? t('web.mygo.voiceRelease', 'Release to stop') : label}
          </Button>
        </div>
      }
    />
  )
}

export function ExternalVoiceSection() {
  const t = useTranslate()
  const [saved, setSaved] = useState<VoiceConfig>()
  const [draft, setDraft] = useState<VoiceConfig>()
  const shortcutInput = useRef<HTMLInputElement>(null)
  const [recording, setRecording] = useState(false)
  const previousShortcut = useRef('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let current = true
    const reload = () => refresh((n) => n + 1)
    window.addEventListener('mygorca-voice-changed', reload)
    void invokeMygo<VoiceConfig>('voice.status')
      .then((config) => {
        if (current) {
          setSaved(config)
          setDraft(config)
          setFailure(false)
        }
      })
      .catch(() => {
        if (current) {
          setFailure(true)
        }
      })
    return () => {
      current = false
      window.removeEventListener('mygorca-voice-changed', reload)
    }
  }, [revision])
  function save(config: VoiceConfig) {
    setBusy(true)
    setFailure(false)
    return runWithFinally(
      async () => {
        try {
          await invokeMygo('voice.save', JSON.stringify(config))
          setSaved(config)
          setDraft(config)
        } catch {
          setFailure(true)
        }
      },
      () => {
        setBusy(false)
      }
    )
  }
  const dirty = draft?.shortcut !== saved?.shortcut || draft?.mode !== saved?.mode
  const modeLabel = t('web.mygo.triggerMode', 'Trigger mode')
  const shortcutLabel = t('web.mygo.voiceShortcut', 'Shortcut')
  return (
    <SettingsGroup
      title={t('web.mygo.externalVoice', 'External voice input')}
      description={t(
        'web.mygo.voiceHint',
        'Use the shortcut configured in your input method. Fn may require a physical HID key. Other shortcuts may trigger system actions.'
      )}
    >
      {saved && draft && (
        <>
          <SettingsSwitchRow
            label={t('web.mygo.voiceEnable', 'Enable on this Mac')}
            checked={saved.enabled}
            disabled={busy}
            onChange={(enabled) =>
              void save(enabled ? { ...draft, enabled } : { ...saved, enabled })
            }
          />
          <SettingsRow
            label={shortcutLabel}
            description={t(
              'web.mygo.voiceRecord',
              'Record a modifier or combination, or type a shortcut by name. Esc cancels recording.'
            )}
            control={
              <div className="flex flex-wrap gap-2">
                <Select
                  disabled={busy}
                  value={presets.includes(draft.shortcut) ? draft.shortcut : ''}
                  onValueChange={(shortcut) => setDraft({ ...draft, shortcut })}
                >
                  <SelectTrigger aria-label={t('web.mygo.voicePresets', 'Presets')}>
                    <SelectValue placeholder={t('web.mygo.voiceCustom', 'Custom')} />
                  </SelectTrigger>
                  <SelectContent>
                    {presets.map((key) => (
                      <SelectItem key={key} value={key}>
                        {key}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    previousShortcut.current = draft.shortcut
                    setRecording(true)
                    shortcutInput.current?.focus()
                  }}
                >
                  {recording
                    ? t('web.mygo.recording', 'Press keys…')
                    : t('web.mygo.record', 'Record')}
                </Button>
                <Input
                  ref={shortcutInput}
                  readOnly={recording}
                  onBlur={() => setRecording(false)}
                  aria-label={shortcutLabel}
                  className="w-48"
                  variant="code"
                  disabled={busy}
                  maxLength={96}
                  value={draft.shortcut}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => setDraft({ ...draft, shortcut: event.target.value })}
                  onKeyDown={(event) => {
                    if (!recording) {
                      return
                    }
                    event.preventDefault()
                    event.stopPropagation()
                    if (event.key === 'Escape') {
                      setDraft({ ...draft, shortcut: previousShortcut.current })
                      setRecording(false)
                      return
                    }
                    const shortcut = recordedShortcut(event)
                    if (shortcut) {
                      setDraft({ ...draft, shortcut })
                    }
                  }}
                  onKeyUp={() => setRecording(false)}
                />
              </div>
            }
          />
          <SettingsRow
            label={modeLabel}
            control={
              <SettingsSegmentedControl<VoiceConfig['mode']>
                ariaLabel={modeLabel}
                value={draft.mode}
                onChange={(mode) => setDraft({ ...draft, mode })}
                options={[
                  { value: 'tap', label: t('web.mygo.tap', 'Tap'), disabled: busy },
                  {
                    value: 'double-tap',
                    label: t('web.mygo.doubleTap', 'Double-tap'),
                    disabled: busy
                  },
                  { value: 'hold', label: t('web.mygo.hold', 'Hold'), disabled: busy }
                ]}
              />
            }
          />
          {dirty && (
            <div data-settings-row="" className="flex justify-end gap-2 py-2">
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(saved)}>
                {t('web.mygo.cancel', 'Cancel')}
              </Button>
              <Button
                size="sm"
                disabled={busy || !draft.shortcut.trim()}
                onClick={() => void save(draft)}
              >
                {t('web.mygo.save', 'Save shortcut')}
              </Button>
            </div>
          )}
          {saved.enabled && <VoicePermission saved={saved} disabled={busy || dirty} />}
        </>
      )}
      {failure && (
        <SettingsRow
          label={
            <span role="alert" className="text-destructive">
              {t(
                'web.mygo.voiceError',
                'Could not load or save. Check the shortcut and confirm changes on this Mac.'
              )}
            </span>
          }
          control={
            <Button variant="outline" size="sm" onClick={() => refresh((n) => n + 1)}>
              {t('web.mygo.reload', 'Reload')}
            </Button>
          }
        />
      )}
    </SettingsGroup>
  )
}

function VoicePermission({ saved, disabled }: { saved: VoiceConfig; disabled: boolean }) {
  const t = useTranslate()
  const [permission, setPermission] = useState<boolean | null>()
  const [revision, recheck] = useState(0)
  const { begin, finish, pending, feedback } = useManualRefreshFeedback()
  useEffect(() => {
    let current = true
    setPermission(undefined)
    void withTimeout(invokeMygo<boolean>('voice.permission'), 5000, null).then((result) => {
      if (current) {
        const next = typeof result === 'boolean' ? result : null
        setPermission(next)
        finish(next !== null)
      }
    })
    return () => {
      current = false
    }
  }, [saved, revision, finish])

  return (
    <>
      <SettingsRow
        label={t('web.mygo.accessibility', 'macOS Accessibility')}
        description={
          permission === null ? (
            <span role="alert" className="text-destructive">
              {t(
                'web.mygo.permissionError',
                'Could not check Accessibility permission. Try again.'
              )}
            </span>
          ) : permission === undefined ? (
            t('web.mygo.unknown', 'Not verified')
          ) : permission ? (
            t('web.mygo.allowed', 'Allowed')
          ) : (
            t(
              'web.mygo.permissionHint',
              'Allow Mygorca in System Settings → Privacy & Security → Accessibility.'
            )
          )
        }
        control={
          <div className="flex flex-wrap items-center gap-2">
            {feedback}
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || pending || permission === undefined}
              aria-busy={pending}
              onClick={() => {
                begin()
                recheck((n) => n + 1)
              }}
            >
              {t('web.mygo.recheck', 'Check again')}
            </Button>
          </div>
        }
      />
      <VoiceTest disabled={disabled || pending || !permission} />
    </>
  )
}
