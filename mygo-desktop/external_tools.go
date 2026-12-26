package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	externalToolsRuleStart = "<!-- mygorca:external-tools:start -->"
	externalToolsRuleEnd   = "<!-- mygorca:external-tools:end -->"
)

func hasRoutingRulesMarker(path string) bool {
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	text := string(data)
	start := strings.Index(text, externalToolsRuleStart)
	end := strings.Index(text, externalToolsRuleEnd)
	return start >= 0 && end > start
}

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
	cliPath, err := exec.LookPath("ego-browser")
	if err != nil {
		cliPath, err = exec.LookPath(filepath.Join(home, ".local", "bin", "ego-browser"))
	}
	cliInstalled := err == nil
	var cliVersion string
	if cliInstalled {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if out, vErr := exec.CommandContext(ctx, cliPath, "--version").Output(); vErr == nil {
			cliVersion = strings.TrimSpace(strings.Split(string(out), "\n")[0])
		}
	}
	return map[string]any{
		"app":         app,
		"cli":         cliInstalled,
		"cliVersion":  cliVersion,
		"skill":       skill,
		"claudeRules": hasRoutingRulesMarker(filepath.Join(home, ".claude", "CLAUDE.md")),
		"codexRules":  hasRoutingRulesMarker(filepath.Join(home, ".codex", "AGENTS.md")),
	}, nil
}
