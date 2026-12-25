package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/egoist/mygo"
)

// MyGo delivers launch args, forwarded args and macOS Apple Events on the main thread.
type desktopLinks struct{ pending bool }

func allowedDesktopLink(raw string) bool {
	return strings.EqualFold(raw, "mygorca://open") || strings.EqualFold(raw, "mygorca://open/")
}

func (d *Desktop) installLinks() {
	activate := func() {
		if w := d.win.Load(); w != nil {
			w.Show()
		} else {
			d.links.pending = true
		}
	}
	reject := func() { fmt.Fprintln(os.Stderr, "Mygorca: rejected external link") }
	mygo.App.OnOpenURL(func(raw string) {
		if !allowedDesktopLink(raw) {
			reject()
			return
		}
		activate()
	})
	// MyGo forwards only registered schemes to OnOpenURL, after OnSecondInstance.
	hasLinks := func(args []string) bool {
		found := false
		for _, arg := range args {
			scheme, _, ok := strings.Cut(arg, ":")
			if !ok || len(scheme) == 1 || strings.HasPrefix(arg, "-") {
				continue
			}
			found = true
			if !strings.EqualFold(scheme, "mygorca") {
				reject()
			}
		}
		return found
	}
	hasLinks(os.Args[1:])
	mygo.App.OnSecondInstance(func(args []string, _ string) {
		if !hasLinks(args) {
			activate()
		}
	})
}
func (l *desktopLinks) ready(w *mygo.Window) {
	if l.pending {
		l.pending = false
		w.Show()
	}
}

func editorArgs(editor, path string) ([]string, error) {
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\x00\r\n") {
		return nil, denied
	}
	if editor == "" {
		return []string{"-t", "--", path}, nil
	}
	app := map[string]string{"code": "Visual Studio Code", "cursor": "Cursor", "zed": "Zed", "devin-desktop": "Devin Desktop", "antigravity-ide": "Antigravity IDE"}[editor]
	if app == "" {
		return nil, errors.New("unsupported external editor")
	}
	return []string{"-a", app, "--", path}, nil
}
func (d *Desktop) openEditor(ctx context.Context, w *mygo.Window, arg string) error {
	if runtime.GOOS != "darwin" {
		return errors.New("external editor unavailable on this platform")
	}
	var req struct{ Path, Editor string }
	if json.Unmarshal([]byte(arg), &req) != nil {
		return denied
	}
	args, err := editorArgs(req.Editor, req.Path)
	if err != nil {
		return err
	}
	if !d.approve(ctx, w, "Open local path in editor?", strings.TrimSpace(req.Editor+"\n"+req.Path)) {
		return denied
	}
	return exec.CommandContext(ctx, "/usr/bin/open", args...).Run()
}

var audioExtensions = []string{"ogg", "mp3", "wav", "m4a", "aac", "flac"}

func pickFilters(op string) []mygo.FileFilter {
	switch op {
	case "pick.image":
		return []mygo.FileFilter{{Name: "Images", Extensions: []string{"png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"}}}
	case "pick.icon":
		return []mygo.FileFilter{{Name: "Repo icon images", Extensions: []string{"png"}}}
	case "pick.audio":
		return []mygo.FileFilter{{Name: "Audio", Extensions: audioExtensions}}
	}
	return nil
}
func pickedIcon(path string) (any, error) {
	fail := func(code, msg string) map[string]any {
		return map[string]any{"ok": false, "errorCode": code, "error": msg}
	}
	const limit = 256 << 10
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, denied
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, denied
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if len(data) > limit {
		return fail("tooLarge", "Repo icon image must be 256KB or smaller."), nil
	}
	if !strings.EqualFold(filepath.Ext(path), ".png") || !bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) {
		return fail("notPng", "Repo icons must be PNG files."), nil
	}
	return map[string]string{"fileName": filepath.Base(path), "dataUrl": "data:image/png;base64," + base64.StdEncoding.EncodeToString(data)}, nil
}
