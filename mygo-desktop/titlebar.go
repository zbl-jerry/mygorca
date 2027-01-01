package main

import (
	"runtime"

	"github.com/egoist/mygo"
)

const titleBarHeight = 36

// applyTitleBarOptions draws the macOS traffic lights over the renderer's 36px title bar, as the Electron window does.
// Other platforms keep the native title bar until the renderer draws their window controls.
func applyTitleBarOptions(opts *mygo.WindowOptions) bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	opts.TitleBarStyle = mygo.TitleBarHiddenInset
	opts.TitleBarHeight = titleBarHeight
	return true
}

// titleBarPreloadScript is read before first paint; the bridge's --mygo-titlebar-* CSS variables arrive later.
func titleBarPreloadScript() string {
	return "window.__MYGO_HIDDEN_TITLEBAR__=true;"
}
