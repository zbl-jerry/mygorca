package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type voiceKey struct {
	code uint16
	flag uint64
}

var voiceModifiers = map[string]voiceKey{
	"cmd": {55, 1 << 20}, "right cmd": {54, 1 << 20}, "shift": {56, 1 << 17}, "right shift": {60, 1 << 17},
	"option": {58, 1 << 19}, "right option": {61, 1 << 19}, "ctrl": {59, 1 << 18}, "right ctrl": {62, 1 << 18}, "fn": {63, 1 << 23},
}
var voiceCodes = map[string]uint16{
	"a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
	"1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "equal": 24, "9": 25, "7": 26, "minus": 27, "8": 28, "0": 29, "bracketright": 30, "o": 31, "u": 32, "bracketleft": 33, "i": 34, "p": 35, "enter": 36, "l": 37, "j": 38, "quote": 39, "k": 40, "semicolon": 41, "backslash": 42, "comma": 43, "slash": 44, "n": 45, "m": 46, "period": 47, "tab": 48, "space": 49, "backquote": 50, "backspace": 51, "escape": 53,
	"f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111, "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "delete": 117, "arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
}

func parseVoiceKeys(shortcut string) ([]voiceKey, error) {
	if len(shortcut) > 96 || strings.ContainsAny(shortcut, "\r\n\t") {
		return nil, denied
	}
	parts := strings.Split(strings.ToLower(shortcut), "+")
	var flags uint64
	var keys []voiceKey
	for i, part := range parts {
		part = strings.TrimSpace(part)
		name := strings.TrimPrefix(part, "left ")
		name = strings.ReplaceAll(strings.ReplaceAll(name, "command", "cmd"), "control", "ctrl")
		if key, ok := voiceModifiers[name]; ok {
			if flags&key.flag != 0 || (i > 0 && i == len(parts)-1) {
				return nil, denied
			}
			flags |= key.flag
			keys = append(keys, key)
		} else if code, ok := voiceCodes[part]; ok && i > 0 && i == len(parts)-1 {
			keys = append(keys, voiceKey{code, 0})
		} else {
			return nil, denied
		}
	}
	return keys, nil
}
func (c voiceConfig) valid() bool {
	_, err := parseVoiceKeys(c.Shortcut)
	return err == nil && (c.Mode == "tap" || c.Mode == "double-tap" || c.Mode == "hold")
}
func (v *voiceTrigger) load(root string) {
	v.path = filepath.Join(root, "voice-config.json")
	v.config = voiceConfig{false, "Right Option", "tap"}
	if privatePath(v.path, 0) != nil {
		return
	}
	var saved voiceConfig
	if data, err := os.ReadFile(v.path); err == nil && json.Unmarshal(data, &saved) == nil && saved.valid() {
		v.config = saved
	}
}
func (v *voiceTrigger) save(c voiceConfig) error {
	if v.path == "" || !c.valid() {
		return denied
	}
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(v.path), ".voice-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), v.path); err != nil {
		return err
	}
	v.config = c
	return nil
}
