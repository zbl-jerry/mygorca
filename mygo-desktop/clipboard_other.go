//go:build !darwin

package main

import (
	"errors"
	"slices"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

func clipboardPaste() (any, error) {
	data, err := mygo.Clipboard.Read(transfer.Text, transfer.PNG)
	if err != nil && !errors.Is(err, transfer.ErrFormat) {
		return nil, err
	}
	text, err := data.Read(transfer.Text)
	if err != nil && !errors.Is(err, transfer.ErrFormat) {
		return nil, err
	}
	return map[string]any{"text": string(text), "hasImage": slices.Contains(data.Formats(), transfer.PNG)}, nil
}
