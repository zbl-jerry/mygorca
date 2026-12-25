package main

import (
	"errors"
	"sync"

	"github.com/ebitengine/purego"
)

type voiceServices struct {
	trusted  func(uintptr) bool
	create   func(uintptr, uint16, bool) uintptr
	setFlags func(uintptr, uint64)
	setType  func(uintptr, uint32)
	post     func(uint32, uintptr)
	release  func(uintptr)
}

var loadVoice = sync.OnceValue(func() *voiceServices {
	lib, err := purego.Dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", purego.RTLD_LAZY|purego.RTLD_LOCAL)
	if err != nil {
		return nil
	}
	var api voiceServices
	for name, dest := range map[string]any{
		"AXIsProcessTrustedWithOptions": &api.trusted,
		"CGEventCreateKeyboardEvent":    &api.create,
		"CGEventSetFlags":               &api.setFlags,
		"CGEventSetType":                &api.setType,
		"CGEventPost":                   &api.post,
		"CFRelease":                     &api.release,
	} {
		symbol, err := purego.Dlsym(lib, name)
		if err != nil {
			purego.Dlclose(lib)
			return nil
		}
		purego.RegisterFunc(dest, symbol)
	}
	return &api
})

func voicePermission() error {
	api := loadVoice()
	if api == nil {
		return noVoice
	}
	if !api.trusted(0) {
		return errors.New("Allow Mygorca in System Settings → Privacy & Security → Accessibility, then retry")
	}
	return nil
}

func pressVoiceKeys(shortcut string) (func(), error) {
	keys, err := parseVoiceKeys(shortcut)
	if err != nil {
		return nil, err
	}
	return loadVoice().press(keys)
}

func (api *voiceServices) press(keys []voiceKey) (func(), error) {
	// Reserve every release before posting anything, even under allocation failure.
	events := make([]uintptr, 2*len(keys))
	var flags uint64
	for i := range events {
		down := i < len(keys)
		key := keys[min(i, len(events)-1-i)]
		event := api.create(0, key.code, down)
		if event == 0 {
			for _, e := range events[:i] {
				api.release(e)
			}
			return nil, noVoice
		}
		events[i] = event
		if key.flag != 0 {
			api.setType(event, 12) // kCGEventFlagsChanged
			flags ^= key.flag
		}
		api.setFlags(event, flags)
	}
	post := func(events []uintptr) {
		for _, e := range events {
			api.post(0, e)
			api.release(e)
		}
	}
	post(events[:len(keys)])
	return func() { post(events[len(keys):]) }, nil
}
