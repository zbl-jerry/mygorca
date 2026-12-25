package main

import (
	"github.com/ebitengine/purego/objc"
	"github.com/egoist/mygo"
)

// Check ownership across both reads without asking a provider to render the image.
func clipboardPaste() (any, error) {
	var result map[string]any
	mygo.RunOnMain(func() {
		board := objc.ID(objc.GetClass("NSPasteboard")).Send(objc.RegisterName("generalPasteboard"))
		if board == 0 {
			return
		}
		count := objc.RegisterName("changeCount")
		before := objc.Send[int](board, count)
		text, hasImage := mygo.Clipboard.ReadText(), clipboardHasImage()
		if before == objc.Send[int](board, count) {
			result = map[string]any{"text": text, "hasImage": hasImage}
		}
	})
	if result == nil {
		return nil, mygo.ErrClipboardChanged
	}
	return result, nil
}
