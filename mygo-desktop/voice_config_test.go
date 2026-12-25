package main

import (
	"os"
	"reflect"
	"testing"
)

func TestVoiceShortcut(t *testing.T) {
	for shortcut, want := range map[string][]voiceKey{
		"Ctrl+Shift+Space": {{59, 1 << 18}, {56, 1 << 17}, {49, 0}},
		"Right Option":     {{61, 1 << 19}}, "Left Command+Right Control+V": {{55, 1 << 20}, {62, 1 << 18}, {9, 0}}, "Fn": {{63, 1 << 23}},
	} {
		got, err := parseVoiceKeys(shortcut)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: %v %v", shortcut, got, err)
		}
	}
	for _, s := range []string{"", "A", "Cmd+", "Cmd+V+X", "Left Shift+Right Shift+Space", "Option+Unknown", "Ctrl+Shift"} {
		if _, err := parseVoiceKeys(s); err == nil {
			t.Fatalf("accepted %q", s)
		}
	}
}
func TestVoicePersistence(t *testing.T) {
	dir := t.TempDir()
	var v voiceTrigger
	v.load(dir)
	want := voiceConfig{true, "Ctrl+Shift+Space", "hold"}
	if err := v.save(want); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(v.path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal(info, err)
	}
	var restored voiceTrigger
	restored.load(dir)
	if restored.config != want {
		t.Fatal(restored.config)
	}
	if err := os.Chmod(v.path, 0644); err != nil {
		t.Fatal(err)
	}
	restored.load(dir)
	if restored.config.Enabled {
		t.Fatal("restored unsafe config")
	}
}
