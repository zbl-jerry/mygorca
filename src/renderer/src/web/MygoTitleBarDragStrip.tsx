import { hasMygoHiddenTitleBar } from './preload-api/mygo'

/** Full-page startup states have no app titlebar; keep the hidden window draggable from the top strip. */
export function MygoTitleBarDragStrip(): React.JSX.Element | null {
  return hasMygoHiddenTitleBar() ? (
    <div aria-hidden className="fixed inset-x-0 top-0 z-50 h-9 [--app-region:drag]" />
  ) : null
}
