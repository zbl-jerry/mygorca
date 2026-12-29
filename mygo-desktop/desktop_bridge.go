package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

var deepLinkIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)
var allowedSettingsSections = map[string]bool{
	"general":   true,
	"advanced":  true,
	"mobile":    true,
	"shortcuts": true,
	"updates":   true,
}

type deepLinkRoute struct {
	Settings  string `json:"settings,omitempty"`
	Workspace string `json:"workspace,omitempty"`
	Session   string `json:"session,omitempty"`
}

func parseDesktopLink(raw string) (deepLinkRoute, bool) {
	if strings.ContainsAny(raw, "\x00\r\n ") {
		return deepLinkRoute{}, false
	}
	u, err := url.Parse(raw)
	if err != nil || !strings.EqualFold(u.Scheme, "mygorca") || u.Opaque != "" || u.User != nil || u.Port() != "" || u.Fragment != "" {
		return deepLinkRoute{}, false
	}
	if !strings.EqualFold(u.Hostname(), "open") {
		return deepLinkRoute{}, false
	}
	if u.RawPath != "" || (u.Path != "" && u.Path != "/") {
		return deepLinkRoute{}, false
	}
	if u.RawQuery == "" {
		return deepLinkRoute{}, true
	}
	values, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return deepLinkRoute{}, false
	}
	var route deepLinkRoute
	for key, list := range values {
		if len(list) != 1 || list[0] == "" {
			return deepLinkRoute{}, false
		}
		val := list[0]
		switch key {
		case "settings":
			if !allowedSettingsSections[val] {
				return deepLinkRoute{}, false
			}
			route.Settings = val
		case "workspace":
			if !deepLinkIDPattern.MatchString(val) || strings.Contains(val, "..") {
				return deepLinkRoute{}, false
			}
			route.Workspace = val
		case "session":
			if !deepLinkIDPattern.MatchString(val) || strings.Contains(val, "..") {
				return deepLinkRoute{}, false
			}
			route.Session = val
		default:
			return deepLinkRoute{}, false
		}
	}
	return route, true
}

func allowedDesktopLink(raw string) bool {
	_, ok := parseDesktopLink(raw)
	return ok
}

// MyGo delivers launch args, forwarded args and macOS Apple Events on the main thread.
type desktopLinks struct {
	pending      bool
	pendingRoute *deepLinkRoute
}

func (d *Desktop) dispatchDeepLink(w *mygo.Window, route deepLinkRoute) {
	if route == (deepLinkRoute{}) || !d.authorized(w) {
		return
	}
	payload, err := json.Marshal(route)
	if err != nil {
		return
	}
	go w.Page().Eval("window.dispatchEvent(new CustomEvent('mygorca-deep-link',{detail:" + string(payload) + "}))")
}

func (d *Desktop) installLinks() {
	activate := func(route *deepLinkRoute) {
		if w := d.win.Load(); w != nil {
			w.Show()
			if route != nil {
				d.dispatchDeepLink(w, *route)
			}
		} else {
			d.links.pending = true
			if route != nil {
				copied := *route
				d.links.pendingRoute = &copied
			}
		}
	}
	reject := func() { fmt.Fprintln(os.Stderr, "Mygorca: rejected external link") }
	mygo.App.OnOpenURL(func(raw string) {
		route, ok := parseDesktopLink(raw)
		if !ok {
			reject()
			return
		}
		activate(&route)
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
			activate(nil)
		}
	})
}

func (l *desktopLinks) ready(d *Desktop, w *mygo.Window) {
	if l.pending {
		l.pending = false
		w.Show()
	}
	if l.pendingRoute != nil {
		route := *l.pendingRoute
		l.pendingRoute = nil
		d.dispatchDeepLink(w, route)
	}
}

var builtinEditors = map[string]string{
	"code":            "Visual Studio Code",
	"cursor":          "Cursor",
	"zed":             "Zed",
	"devin-desktop":   "Devin Desktop",
	"antigravity-ide": "Antigravity IDE",
	"idea":            "IntelliJ IDEA",
	"webstorm":        "WebStorm",
	"goland":          "GoLand",
	"pycharm":         "PyCharm",
	"windsurf":        "Windsurf",
	"trae":            "Trae",
	"sublime":         "Sublime Text",
	"neovide":         "Neovide",
}

type customEditorRegistry struct {
	mu      sync.Mutex
	root    string
	editors map[string]string
}

func (r *customEditorRegistry) load(root string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.root = root
	r.editors = map[string]string{}
	path := filepath.Join(root, "editors.json")
	if err := privatePath(path, 0); err != nil {
		return
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var saved map[string]string
	if json.Unmarshal(data, &saved) != nil {
		return
	}
	for id, appPath := range saved {
		if validCustomEditorEntry(id, appPath) {
			r.editors[id] = appPath
		}
	}
}

func (r *customEditorRegistry) lookup(id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.editors[id]
}

func (r *customEditorRegistry) register(id, appPath string) error {
	if !validCustomEditorEntry(id, appPath) {
		return errors.New("custom editor must be a signed .app inside /Applications or ~/Applications")
	}
	if runtime.GOOS == "darwin" {
		if err := exec.Command("/usr/bin/codesign", "--verify", "--strict", appPath).Run(); err != nil {
			return errors.New("custom editor failed macOS code signature verification")
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.root == "" {
		return denied
	}
	if r.editors == nil {
		r.editors = map[string]string{}
	}
	next := make(map[string]string, len(r.editors)+1)
	for k, v := range r.editors {
		next[k] = v
	}
	next[id] = appPath
	data, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	if err := writePrivateFile(filepath.Join(r.root, "editors.json"), data); err != nil {
		return err
	}
	r.editors = next
	return nil
}

func withinApplicationsPrefix(target string) bool {
	if !filepath.IsAbs(target) || !strings.HasSuffix(target, ".app") {
		return false
	}
	home, _ := os.UserHomeDir()
	allowedPrefixes := []string{"/Applications/"}
	if home != "" {
		allowedPrefixes = append(allowedPrefixes, filepath.Join(home, "Applications")+"/")
	}
	for _, prefix := range allowedPrefixes {
		if strings.HasPrefix(target, prefix) {
			return true
		}
	}
	return false
}

func validCustomEditorEntry(id, appPath string) bool {
	if !deepLinkIDPattern.MatchString(id) || strings.HasPrefix(id, "-") || builtinEditors[id] != "" {
		return false
	}
	if !filepath.IsAbs(appPath) || strings.ContainsAny(appPath, "\x00\r\n") || !strings.HasSuffix(appPath, ".app") {
		return false
	}
	cleaned := filepath.Clean(appPath)
	if cleaned != appPath || !withinApplicationsPrefix(cleaned) {
		return false
	}
	if _, err := os.Lstat(cleaned); err == nil {
		resolved, err := filepath.EvalSymlinks(cleaned)
		if err != nil || !withinApplicationsPrefix(filepath.Clean(resolved)) {
			return false
		}
	} else if !os.IsNotExist(err) {
		return false
	}
	return true
}

func writePrivateFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if err := f.Chmod(0600); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func editorArgsWithCustom(editor, path string, customLookup func(string) string) ([]string, error) {
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\x00\r\n") {
		return nil, denied
	}
	if editor == "" {
		return []string{"-t", "--", path}, nil
	}
	if app := builtinEditors[editor]; app != "" {
		return []string{"-a", app, "--", path}, nil
	}
	if customLookup != nil {
		if appPath := customLookup(editor); appPath != "" && validCustomEditorEntry(editor, appPath) {
			return []string{"-a", appPath, "--", path}, nil
		}
	}
	return nil, errors.New("unsupported external editor")
}

func editorArgs(editor, path string) ([]string, error) {
	return editorArgsWithCustom(editor, path, nil)
}

func (d *Desktop) openEditor(ctx context.Context, w *mygo.Window, arg string) error {
	if runtime.GOOS != "darwin" {
		return errors.New("external editor unavailable on this platform")
	}
	var req struct{ Path, Editor string }
	if json.Unmarshal([]byte(arg), &req) != nil {
		return denied
	}
	args, err := editorArgsWithCustom(req.Editor, req.Path, d.editors.lookup)
	if err != nil {
		return err
	}
	if !d.approveEditor(ctx, w, req.Editor, req.Path) {
		return denied
	}
	return exec.CommandContext(ctx, "/usr/bin/open", args...).Run()
}

func (d *Desktop) registerCustomEditor(w *mygo.Window) error {
	if runtime.GOOS != "darwin" {
		return errors.New("external editor registration is only supported on macOS")
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:  w,
		Title:   "Select a signed editor .app in Applications",
		Filters: []mygo.FileFilter{{Name: "Applications", Extensions: []string{"app"}}},
	})
	if err != nil || len(paths) == 0 {
		return err
	}
	appPath := filepath.Clean(paths[0])
	base := strings.TrimSuffix(filepath.Base(appPath), ".app")
	id := strings.ToLower(strings.ReplaceAll(base, " ", "-"))
	if !confirm(w, "Register external editor?", fmt.Sprintf("Alias: %s\nApp: %s\n\nMygorca will verify the app signature before saving.", id, appPath)) || !d.authorized(w) {
		return nil
	}
	if err := d.editors.register(id, appPath); err != nil {
		return err
	}
	mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "External editor registered", Detail: fmt.Sprintf("Alias: %s\nApp: %s", id, appPath)})
	return nil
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
