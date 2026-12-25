import { useState } from 'react'
import { cn } from '@/lib/class-names'
import type { AppRailAccount } from './AppRailAccountMenu'

export function AppRailAccountAvatar({
  account,
  className
}: {
  account: AppRailAccount
  className?: string
}): React.JSX.Element {
  const src = account.avatarUrl
  const [result, setResult] = useState<{ src: string; loaded: boolean } | null>(null)
  const settled = result && result.src === src ? result : null
  const loaded = settled?.loaded === true

  return (
    <span
      aria-hidden
      className={cn(
        'relative flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-foreground/15 text-3xs font-semibold text-foreground',
        className
      )}
    >
      <span className={loaded ? 'hidden forced-colors:inline' : undefined}>{account.initial}</span>
      {src && settled?.loaded !== false ? (
        <img
          key={src}
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          className={cn(
            'absolute inset-0 size-full object-cover forced-colors:hidden',
            !loaded && 'opacity-0'
          )}
          onLoad={() => setResult({ src, loaded: true })}
          onError={() => setResult({ src, loaded: false })}
        />
      ) : null}
    </span>
  )
}
