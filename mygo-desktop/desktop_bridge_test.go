package main

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestDesktopLinkAllowlist(t *testing.T) {
	for _, raw := range []string{"mygorca://open", "MYGORCA://OPEN/"} {
		if !allowedDesktopLink(raw) {
			t.Errorf("refused %s", raw)
		}
	}
	for _, raw := range []string{"orca://open", "mygorca://skill/share", "mygorca://open?url=https://example.org", "mygorca://user@open", "mygorca://open:443", "mygorca://open/%2e%2e", "mygorca://open#token", "mygorca:open"} {
		if allowedDesktopLink(raw) {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestEditorLaunchBoundary(t *testing.T) {
	path := filepath.Join(t.TempDir(), "space ; $(touch test)")
	for editor, expected := range map[string][]string{"code": {"-a", "Visual Studio Code", "--", path}, "cursor": {"-a", "Cursor", "--", path}, "zed": {"-a", "Zed", "--", path}, "": {"-t", "--", path}} {
		if args, err := editorArgs(editor, path); err != nil || !slices.Equal(args, expected) {
			t.Errorf("%s: %v %v", editor, args, err)
		}
	}
	for _, editor := range []string{"/bin/sh", "code --install-extension", "Terminal"} {
		if _, err := editorArgs(editor, path); err == nil {
			t.Errorf("allowed %s", editor)
		}
	}
}
