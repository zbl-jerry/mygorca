import type { CSSProperties } from 'react'

type AppRegion = 'drag' | 'no-drag'
type AppRegionStyle = CSSProperties & {
  WebkitAppRegion?: AppRegion
  '--app-region'?: AppRegion
}

/** Electron reads WebkitAppRegion; MyGo's CSS mirrors it through the --app-region twin. */
export function appRegionStyle(region: AppRegion): CSSProperties {
  const style: AppRegionStyle = { WebkitAppRegion: region, '--app-region': region }
  return style
}

export function withAppRegion(style: CSSProperties | undefined, region: AppRegion): CSSProperties {
  return { ...style, ...appRegionStyle(region) }
}
