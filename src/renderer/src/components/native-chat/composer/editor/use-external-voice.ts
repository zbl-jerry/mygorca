import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo, invokeMygo } from '@/web/preload-api/mygo'

type Voice = { enabled: boolean; mode: 'tap' | 'double-tap' | 'hold' | '' }

export function useExternalVoice(field: RefObject<{ focus(): void } | null>, disabled: boolean) {
  const [voice, setVoice] = useState<Voice>()
  const [pressed, setPressed] = useState(false)
  const pending = useRef<Promise<void> | null>(null)
  const release = useCallback(() => {
    const start = pending.current
    if (!start) {
      return
    }
    pending.current = null
    setPressed(false)
    void start.then(() => invokeMygo('voice.stop')).catch(() => {})
  }, [])

  useEffect(() => {
    if (!selfHosted || !hasMygo()) {
      return
    }
    let disposed = false
    const refresh = () => {
      release()
      void invokeMygo<Voice>('voice.status')
        .catch(() => undefined)
        .then((config) => {
          if (!disposed) {
            setVoice(config)
          }
        })
    }
    refresh()
    window.addEventListener('mygorca-voice-changed', refresh)
    window.addEventListener('blur', release)
    return () => {
      disposed = true
      release()
      window.removeEventListener('mygorca-voice-changed', refresh)
      window.removeEventListener('blur', release)
    }
  }, [release])

  const start = useCallback(() => {
    if (!voice?.enabled || disabled || pending.current || !field.current) {
      return
    }
    field.current.focus()
    const target = document.activeElement
    if (
      !document.hasFocus() ||
      !(
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      )
    ) {
      return
    }
    const request = invokeMygo<void>('voice.start')
    if (voice.mode === 'hold') {
      pending.current = request
      setPressed(true)
    }
    void request.catch(() => {
      if (pending.current === request) {
        pending.current = null
        setPressed(false)
      }
      toast.error(
        translate(
          'web.mygo.voiceUnavailable',
          'Check the external voice shortcut and Accessibility permission in Mygorca.'
        )
      )
    })
  }, [disabled, field, voice])
  return {
    dictationDisabled: !voice?.enabled || disabled,
    isDictating: pressed,
    isDictationHoldMode: voice?.mode === 'hold',
    toggleDictation: start,
    startHoldDictation: start,
    stopHoldDictation: release
  }
}
