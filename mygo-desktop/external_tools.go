package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func externalToolsStatus(arg string) (any, error) {
	if arg != "" || runtime.GOOS != "darwin" {
		return nil, denied
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	var app, skill bool
	for _, dir := range []string{"/Applications", filepath.Join(home, "Applications")} {
		for _, name := range []string{"Ego Lite.app", "ego lite.app"} {
			if info, err := os.Stat(filepath.Join(dir, name, "Contents", "Info.plist")); err == nil && info.Mode().IsRegular() {
				app = true
			}
		}
	}
	for _, dir := range []string{".agents", ".claude", ".codex"} {
		if info, err := os.Stat(filepath.Join(home, dir, "skills", "ego-browser", "SKILL.md")); err == nil && info.Mode().IsRegular() {
			skill = true
		}
	}
	_, err = exec.LookPath("ego-browser")
	if err != nil {
		_, err = exec.LookPath(filepath.Join(home, ".local", "bin", "ego-browser"))
	}
	return map[string]bool{"app": app, "cli": err == nil, "skill": skill}, nil
}
