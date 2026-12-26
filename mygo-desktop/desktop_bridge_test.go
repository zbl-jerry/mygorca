package main

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestDesktopLinkAllowlist(t *testing.T) {
	for _, raw := range []string{
		"mygorca://open",
		"MYGORCA://OPEN/",
		"mygorca://open?settings=advanced",
		"mygorca://open?settings=updates",
		"mygorca://open?workspace=ws_123&session=sess-456",
	} {
		if !allowedDesktopLink(raw) {
			t.Errorf("refused %s", raw)
		}
	}
	route, ok := parseDesktopLink("mygorca://open?settings=advanced&workspace=repo:main")
	if !ok || route.Settings != "advanced" || route.Workspace != "repo:main" || route.Session != "" {
		t.Fatalf("unexpected route: %+v ok=%v", route, ok)
	}
	for _, raw := range []string{
		"orca://open",
		"mygorca://skill/share",
		"mygorca://open?url=https://example.org",
		"mygorca://open?settings=evil",
		"mygorca://open?workspace=../etc",
		"mygorca://open?settings=advanced&settings=mobile",
		"mygorca://user@open",
		"mygorca://open:443",
		"mygorca://open/%2e%2e",
		"mygorca://open#token",
		"mygorca:open",
	} {
		if allowedDesktopLink(raw) {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestEditorLaunchBoundary(t *testing.T) {
	path := filepath.Join(t.TempDir(), "space ; $(touch test)")
	for editor, expected := range map[string][]string{
		"code":     {"-a", "Visual Studio Code", "--", path},
		"cursor":   {"-a", "Cursor", "--", path},
		"zed":      {"-a", "Zed", "--", path},
		"idea":     {"-a", "IntelliJ IDEA", "--", path},
		"goland":   {"-a", "GoLand", "--", path},
		"windsurf": {"-a", "Windsurf", "--", path},
		"sublime":  {"-a", "Sublime Text", "--", path},
		"":         {"-t", "--", path},
	} {
		if args, err := editorArgs(editor, path); err != nil || !slices.Equal(args, expected) {
			t.Errorf("%s: %v %v", editor, args, err)
		}
	}
	custom := func(id string) string {
		if id == "nova" {
			return "/Applications/Nova.app"
		}
		return ""
	}
	if args, err := editorArgsWithCustom("nova", path, custom); err != nil || !slices.Equal(args, []string{"-a", "/Applications/Nova.app", "--", path}) {
		t.Errorf("custom editor failed: %v %v", args, err)
	}
	if validCustomEditorEntry("bad", "/tmp/Evil.app") || validCustomEditorEntry("code", "/Applications/Code.app") || validCustomEditorEntry("bad", "/Applications/../../tmp/Evil.app") {
		t.Errorf("accepted invalid custom editor")
	}
	for _, editor := range []string{"/bin/sh", "code --install-extension", "Terminal"} {
		if _, err := editorArgs(editor, path); err == nil {
			t.Errorf("allowed %s", editor)
		}
	}
}
