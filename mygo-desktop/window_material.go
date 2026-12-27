package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"

	"github.com/egoist/mygo"
)

const (
	windowMaterialOff         = "off"
	windowMaterialTranslucent = "translucent"
	windowMaterialBlur        = "blur"
)

type windowMaterialConfig struct {
	Material string `json:"material"`
}

func isValidWindowMaterial(raw string) bool {
	return raw == windowMaterialOff || raw == windowMaterialTranslucent || raw == windowMaterialBlur
}

func normalizeWindowMaterial(raw string) string {
	switch raw {
	case windowMaterialTranslucent, windowMaterialBlur:
		return raw
	default:
		return windowMaterialOff
	}
}

func loadWindowMaterial(root string, reduceTransparency bool) string {
	if reduceTransparency {
		return windowMaterialOff
	}
	path := filepath.Join(root, "window-material.json")
	if privatePath(path, 0) != nil {
		return windowMaterialOff
	}
	var saved windowMaterialConfig
	data, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(data, &saved) != nil {
		return windowMaterialOff
	}
	return normalizeWindowMaterial(saved.Material)
}

func saveWindowMaterial(root, material string) error {
	if root == "" || !isValidWindowMaterial(material) {
		return denied
	}
	path := filepath.Join(root, "window-material.json")
	if err := os.MkdirAll(root, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(windowMaterialConfig{Material: material})
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(root, ".window-material-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		return err
	}
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

func windowMaterialPreloadScript(material string) string {
	return "window.__MYGO_WINDOW_MATERIAL__=" + strconv.Quote(normalizeWindowMaterial(material)) + ";"
}

func applyWindowMaterialOptions(opts *mygo.WindowOptions, material string) {
	material = normalizeWindowMaterial(material)
	opts.Page.PreloadScript = windowMaterialPreloadScript(material)
	switch material {
	case windowMaterialTranslucent:
		opts.Transparent = true
	case windowMaterialBlur:
		opts.Vibrancy = mygo.VibrancyUnderWindow
	}
}

func (d *Desktop) setWindowMaterialSuppressed(w *mygo.Window, arg string) error {
	if arg != "true" && arg != "false" {
		return denied
	}
	if d.windowMaterial != windowMaterialBlur {
		return nil
	}
	if arg == "true" {
		w.SetVibrancy(mygo.VibrancyNone)
	} else {
		w.SetVibrancy(mygo.VibrancyUnderWindow)
	}
	return nil
}

func (d *Desktop) relaunchDesktop(ctx context.Context, w *mygo.Window) error {
	if !d.approve(ctx, w, "Restart Mygorca?", "Mygorca will reopen its window to apply the change. Running terminals will stay alive.") {
		return denied
	}
	d.lifecycle.Lock()
	defer d.lifecycle.Unlock()
	if !d.win.CompareAndSwap(w, nil) {
		return denied
	}
	if d.keep != nil {
		d.keep.Store(committedBinding(d.root))
	}
	mygo.App.Relaunch()
	return nil
}
