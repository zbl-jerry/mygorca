package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func TestWindowMaterialConfigRoundTripAndGuards(t *testing.T) {
	root := t.TempDir()
	if got := loadWindowMaterial(root, false); got != windowMaterialOff {
		t.Fatalf("missing file: got %q, want %q", got, windowMaterialOff)
	}
	if err := saveWindowMaterial(root, "invalid"); err == nil {
		t.Fatal("expected invalid material to fail")
	}
	if err := saveWindowMaterial(root, windowMaterialBlur); err != nil {
		t.Fatalf("saveWindowMaterial(blur): %v", err)
	}
	info, err := os.Stat(filepath.Join(root, "window-material.json"))
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode: got %o, want 600", info.Mode().Perm())
	}
	if got := loadWindowMaterial(root, false); got != windowMaterialBlur {
		t.Fatalf("load(blur): got %q, want %q", got, windowMaterialBlur)
	}
	if got := loadWindowMaterial(root, true); got != windowMaterialOff {
		t.Fatalf("load with reduceTransparency: got %q, want %q", got, windowMaterialOff)
	}
	if err := os.Chmod(filepath.Join(root, "window-material.json"), 0o644); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	if got := loadWindowMaterial(root, false); got != windowMaterialOff {
		t.Fatalf("unsafe permissions: got %q, want %q", got, windowMaterialOff)
	}
}

func TestApplyWindowMaterialOptions(t *testing.T) {
	var blurOpts mygo.WindowOptions
	applyWindowMaterialOptions(&blurOpts, windowMaterialBlur)
	if blurOpts.Transparent || blurOpts.Vibrancy != mygo.VibrancyUnderWindow {
		t.Fatalf("blur opts: Transparent=%v Vibrancy=%q", blurOpts.Transparent, blurOpts.Vibrancy)
	}
	if blurOpts.Page.PreloadScript != `window.__MYGO_WINDOW_MATERIAL__="blur";` {
		t.Fatalf("blur preload: %q", blurOpts.Page.PreloadScript)
	}

	var transOpts mygo.WindowOptions
	applyWindowMaterialOptions(&transOpts, windowMaterialTranslucent)
	if !transOpts.Transparent || transOpts.Vibrancy != "" {
		t.Fatalf("translucent opts: Transparent=%v Vibrancy=%q", transOpts.Transparent, transOpts.Vibrancy)
	}
}
