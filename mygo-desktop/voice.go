package main

import (
	"context"
	"encoding/json"
	"errors"
	"runtime"
	"time"

	"github.com/egoist/mygo"
)

type voiceConfig struct {
	Enabled  bool   `json:"enabled"`
	Shortcut string `json:"shortcut"`
	Mode     string `json:"mode"`
}

// All state transitions, including delayed taps, run on the window thread.
type voiceTrigger struct {
	path       string
	config     voiceConfig
	keyUp      func()
	generation uint64
}

func (v *voiceTrigger) release() {
	mygo.RunOnMain(func() {
		v.generation++
		if v.keyUp != nil {
			v.keyUp()
			v.keyUp = nil
		}
	})
}

func (d *Desktop) configureVoice(w *mygo.Window) error {
	d.voice.release()
	keys := []string{"Cancel", "Disable", "Fn", "Right Option", "Option+Space", "Cmd+Shift+V"}
	choice, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "External voice input presets", Detail: "For custom shortcuts, use Settings → Advanced. If Fn requires a hardware key, try Right Option or Option+Space. Other apps may assign actions such as paste to these shortcuts.", Buttons: keys, CancelButton: 0})
	if err != nil || choice.Button < 1 || choice.Button >= len(keys) {
		return err
	}
	var config voiceConfig
	mygo.RunOnMain(func() { config = d.voice.config })
	config.Enabled = false
	if choice.Button > 1 {
		action, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Enable " + keys[choice.Button] + " for voice input?", Detail: "Mygorca will send this shortcut when you use the voice button. Requires macOS Accessibility access. Hold releases automatically after 60 seconds.", Buttons: []string{"Cancel", "Tap", "Double-Tap", "Hold"}, CancelButton: 0})
		if err != nil || action.Button < 1 || action.Button > 3 {
			return err
		}
		config = voiceConfig{true, keys[choice.Button], []string{"", "tap", "double-tap", "hold"}[action.Button]}
	}
	return d.saveVoice(context.Background(), w, config)
}

func (d *Desktop) saveVoice(ctx context.Context, w *mygo.Window, config voiceConfig) error {
	err := denied
	mygo.RunOnMain(func() {
		if ctx.Err() != nil || !d.authorized(w) {
			return
		}
		d.voice.release()
		if err = d.voice.save(config); err == nil {
			go w.Page().Eval("window.dispatchEvent(new Event('mygorca-voice-changed'))")
		}
	})
	return err
}

func (v *voiceTrigger) after(delay time.Duration, action func()) {
	token := v.generation
	time.AfterFunc(delay, func() {
		mygo.RunOnMain(func() {
			if token == v.generation {
				action()
			}
		})
	})
}

func (d *Desktop) voiceRequest(ctx context.Context, w *mygo.Window, op, arg string) (any, error) {
	if runtime.GOOS != "darwin" || ctx.Err() != nil || !d.authorized(w) {
		return nil, denied
	}
	if op == "voice.save" {
		var config voiceConfig
		if len(arg) > 512 || json.Unmarshal([]byte(arg), &config) != nil || !config.valid() {
			return nil, denied
		}
		if config.Enabled && !d.approve(ctx, w, "Enable external voice input?", config.Shortcut+" ("+config.Mode+"). This sends a system shortcut and may trigger other actions, including paste.") {
			return nil, denied
		}
		return nil, d.saveVoice(ctx, w, config)
	}
	if arg != "" {
		return nil, denied
	}
	if op == "voice.start" {
		ctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		ready, err := w.Page().EvalContext(ctx, `document.hasFocus() && navigator.userActivation?.isActive &&
			(document.activeElement?.isContentEditable || document.activeElement?.matches('input:read-write:not([type=password]), textarea:read-write'))`)
		if err != nil || ready != true {
			return nil, denied
		}
	}
	var result any
	err := denied
	mygo.RunOnMain(func() {
		v := &d.voice
		switch op {
		case "voice.permission":
			result, err = voicePermission() == nil, nil
		case "voice.status":
			result, err = v.config, nil
		case "voice.stop":
			v.release()
			err = nil
		case "voice.start":
			if ctx.Err() != nil || !v.config.Enabled || v.keyUp != nil || !d.authorized(w) || !w.IsFocused() {
				return
			}
			if err = voicePermission(); err != nil {
				return
			}
			if ctx.Err() != nil || !d.authorized(w) || !w.IsFocused() {
				err = denied
				return
			}
			v.keyUp, err = pressVoiceKeys(v.config.Shortcut)
			if err != nil {
				return
			}
			if v.config.Mode == "hold" {
				v.generation++
				v.after(time.Minute, v.release)
				return
			}
			v.release()
			if v.config.Mode == "double-tap" {
				v.after(100*time.Millisecond, func() {
					if !d.authorized(w) || !w.IsFocused() || voicePermission() != nil {
						return
					}
					if up, e := pressVoiceKeys(v.config.Shortcut); e == nil {
						up()
					}
				})
			}
		}
	})
	return result, err
}

var noVoice = errors.New("External voice shortcuts are unavailable on this system")
