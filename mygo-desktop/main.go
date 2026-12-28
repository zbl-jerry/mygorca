package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

var orcaUpstreamTag, commit, buildTime string
var denied = errors.New("desktop request denied")

type sessionGrants struct {
	mu            sync.Mutex
	clipboardRead bool
	editors       map[string]bool
}

func (g *sessionGrants) clear() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.clipboardRead = false
	g.editors = nil
}

func (g *sessionGrants) hasClipboardRead() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.clipboardRead
}

func (g *sessionGrants) grantClipboardRead() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.clipboardRead = true
}

func (g *sessionGrants) hasEditor(editor string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.editors[editor]
}

func (g *sessionGrants) grantEditor(editor string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.editors == nil {
		g.editors = map[string]bool{}
	}
	g.editors[editor] = true
}

type Desktop struct {
	links          desktopLinks
	banners        desktopNotifications
	tray           trayController
	editors        customEditorRegistry
	updates        updateTracker
	grants         sessionGrants
	lifecycle      sync.Mutex
	revoked        atomic.Bool
	quitting       atomic.Bool
	updating       atomic.Bool
	host           *host
	voice          voiceTrigger
	awake          desktopAwake
	win            atomic.Pointer[mygo.Window]
	approval       atomic.Pointer[approvalPrompt]
	root           string
	keep           *atomic.Bool
	windowMaterial string
}

type approvalPrompt struct {
	VerificationURL, UserCode, FlowID string
}

func (d *Desktop) rememberApproval(prompt *approvalPrompt) bool {
	previous := d.approval.Swap(prompt)
	return prompt != nil && (previous == nil || *previous != *prompt)
}

func (d *Desktop) openApproval(ctx context.Context, w *mygo.Window, p *approvalPrompt) error {
	if p == nil {
		return errors.New("No pending browser approval")
	}
	if !allowedURL(p.VerificationURL) || !strings.HasPrefix(p.VerificationURL, "https://") || !d.approve(ctx, w, "Verify code "+p.UserCode+" on the approval page", strings.Split(p.VerificationURL, "?")[0]) {
		return denied
	}
	if current := d.approval.Load(); current == nil || *current != *p {
		return denied
	}
	return mygo.Shell.OpenExternal(p.VerificationURL)
}

func confirm(w *mygo.Window, title, detail string) bool {
	ok, err := confirmChoice(w, title, detail)
	return err == nil && ok
}

func confirmChoice(w *mygo.Window, title, detail string) (bool, error) {
	result, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: title, Detail: detail, Buttons: []string{"Cancel", "Continue"}, DefaultButton: 0, CancelButton: 0})
	return result.Button == 1, err
}
func allowedURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.User == nil && u.Hostname() != ""
}

func (d *Desktop) authorized(w *mygo.Window) bool {
	if w == nil || d.win.Load() != w || d.revoked.Load() || d.host.disconnected.Load() || w.IsDestroyed() || w.Page().URL() != d.host.origin+"/web-index.html" {
		return false
	}
	select {
	case <-d.host.done:
		return false
	default:
		return true
	}
}

func (d *Desktop) verified(ctx context.Context, w *mygo.Window) bool {
	if ctx.Err() != nil || !d.authorized(w) {
		return false
	}
	value, err := d.host.requestContext(ctx, "host.verifyDevice", "")
	return err == nil && string(value) == "true" && ctx.Err() == nil && d.authorized(w)
}

func (d *Desktop) approve(ctx context.Context, w *mygo.Window, title, detail string) bool {
	return d.verified(ctx, w) && confirm(w, title, detail) && d.verified(ctx, w)
}

func (d *Desktop) approveClipboardRead(ctx context.Context, w *mygo.Window) bool {
	if !d.verified(ctx, w) {
		return false
	}
	if d.grants.hasClipboardRead() {
		return true
	}
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:        w,
		Message:       "Paste from clipboard?",
		Detail:        "Allow Mygorca to read the current clipboard. Session access resets when the window closes or reloads.",
		Buttons:       []string{"Cancel", "Allow Once", "Allow for This Session"},
		DefaultButton: 1,
		CancelButton:  0,
	})
	if err != nil || res.Button < 1 || !d.verified(ctx, w) {
		return false
	}
	if res.Button == 2 {
		d.grants.grantClipboardRead()
	}
	return true
}

func (d *Desktop) approveEditor(ctx context.Context, w *mygo.Window, editor, path string) bool {
	if !d.verified(ctx, w) {
		return false
	}
	key := editor
	if key == "" {
		key = "__default__"
	}
	if d.grants.hasEditor(key) {
		return true
	}
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:        w,
		Message:       "Open local path in editor?",
		Detail:        strings.TrimSpace(editor + "\n" + path),
		Buttons:       []string{"Cancel", "Open Once", "Allow Editor This Session"},
		DefaultButton: 1,
		CancelButton:  0,
	})
	if err != nil || res.Button < 1 || !d.verified(ctx, w) {
		return false
	}
	if res.Button == 2 {
		d.grants.grantEditor(key)
	}
	return true
}

func (d *Desktop) confirmChange(ctx context.Context, w *mygo.Window, op, arg string) (json.RawMessage, error) {
	if !d.verified(ctx, w) || len(arg) > 8192 {
		return nil, denied
	}
	payload, err := json.Marshal(map[string]string{"op": op, "arg": arg})
	if err != nil {
		return nil, denied
	}
	raw, err := d.host.requestContext(ctx, "host.preview", string(payload))
	var preview struct{ Ticket, Detail string }
	if err != nil || json.Unmarshal(raw, &preview) != nil || preview.Ticket == "" || preview.Detail == "" || !d.verified(ctx, w) {
		return nil, denied
	}
	ok, err := confirmChoice(w, "Allow local host change: "+op+"?", preview.Detail)
	if err != nil || !d.verified(ctx, w) {
		return nil, denied
	}
	if !ok {
		return nil, errors.New("desktop change cancelled")
	}
	return d.host.requestContext(ctx, "host.accept", preview.Ticket)
}

func clipboardHasImage() bool {
	return slices.Contains(mygo.Clipboard.Formats(), transfer.PNG)
}

func (d *Desktop) Invoke(ctx context.Context, op, arg string) (any, error) {
	w := mygo.CallerWindow(ctx)
	if w == nil || mygo.CallerPage(ctx) != w.Page() || ctx.Err() != nil || !d.authorized(w) {
		return nil, denied
	}
	switch op {
	case "clipboard.write", "clipboard.hasImage", "notify", "notify.dismiss", "notify.ack", "notify.settings", "notify.sound", "voice.status", "voice.start", "voice.save", "voice.permission", "tools.status", "cli.status", "awake.status", "login.get", "update.status", "update.check", "update.install", "update.retryRecovery", "window.saveMaterial", "window.setMaterialSuppressed":
		if !d.verified(ctx, w) {
			return nil, denied
		}
	}
	var value json.RawMessage
	var err error
	switch op {
	case "pick.directory", "pick.file", "pick.image", "pick.icon", "pick.audio", "relay.import":
		return d.pick(ctx, w, op)
	case "open.url":
		if !allowedURL(arg) || !d.approve(ctx, w, "Open in browser?", arg) {
			return nil, denied
		}
		return nil, mygo.Shell.OpenExternal(arg)
	case "open.editor":
		return nil, d.openEditor(ctx, w, arg)
	case "open.folder":
		if !filepath.IsAbs(arg) || !d.approve(ctx, w, "Open local path?", arg) {
			return nil, denied
		}
		mygo.Shell.ShowItemInFolder(arg)
		return nil, nil
	case "clipboard.write":
		mygo.Clipboard.WriteText(arg)
		return nil, nil
	case "clipboard.hasImage":
		return clipboardHasImage(), nil
	case "clipboard.read", "clipboard.png", "clipboard.paste":
		if !d.approveClipboardRead(ctx, w) {
			return nil, denied
		}
		switch op {
		case "clipboard.paste":
			return clipboardPaste()
		case "clipboard.png":
			return base64.StdEncoding.EncodeToString(mygo.Clipboard.ReadImage()), nil
		}
		return mygo.Clipboard.ReadText(), nil
	case "clipboard.writePng":
		data, err := base64.StdEncoding.DecodeString(arg)
		if err != nil || len(data) > 32<<20 || !d.verified(ctx, w) {
			return nil, denied
		}
		return nil, mygo.Clipboard.WriteImage(data)
	case "tools.status":
		return externalToolsStatus(arg)
	case "awake.set":
		return nil, d.setAwake(ctx, w, arg)
	case "awake.status":
		if arg != "" {
			return nil, denied
		}
		var status awakeStatus
		mygo.RunOnMain(func() { status = d.awake.status() })
		return status, nil
	case "cli.status":
		if arg != "" {
			return nil, denied
		}
		return mygorcaCliStatus(), nil
	case "update.status":
		return d.updates.snapshot(), nil
	case "update.check":
		if !d.lifecycle.TryLock() {
			return d.updates.snapshot(), nil
		}
		defer d.lifecycle.Unlock()
		return d.checkUpdateSilently(ctx, w)
	case "update.install":
		if err := d.checkUpdate(w); err != nil {
			return nil, err
		}
		return d.updates.snapshot(), nil
	case "update.retryRecovery":
		return d.retryUpdateRecovery(ctx, w)
	case "voice.status", "voice.start", "voice.stop", "voice.save", "voice.permission":
		return d.voiceRequest(ctx, w, op, arg)
	case "notify", "notify.dismiss", "notify.ack", "notify.settings", "notify.sound":
		return d.banners.request(ctx, op, arg)
	case "login.get":
		return mygo.App.OpenAtLogin(), nil
	case "login.set":
		if (arg != "true" && arg != "false") || !d.approve(ctx, w, "Change start at login?", arg) {
			return nil, denied
		}
		return nil, mygo.App.SetOpenAtLogin(arg == "true")
	case "window.saveMaterial":
		return nil, saveWindowMaterial(d.root, arg)
	case "window.setMaterialSuppressed":
		return nil, d.setWindowMaterialSuppressed(w, arg)
	case "app.relaunch":
		return nil, d.relaunchDesktop(ctx, w)
	case "relay.forward", "relay.stopForward", "cloud.test", "cloud.switch", "account.out", "account.start", "relay.forget", "settings.proxy", "settings.proxyManual", "settings.proxyTest", "claude.edit":
		value, err = d.confirmChange(ctx, w, op, arg)
	case "claude.list", "settings.proxyStatus", "relay.suspend", "relay.resume", "relay.forwards", "account.list", "account.status", "account.cancel", "account.refresh", "account.wait", "cloud.settings", "relay.list":
		value, err = d.host.requestContext(ctx, op, arg)
	default:
		return nil, denied
	}
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil || !d.authorized(w) {
		return nil, denied
	}
	if op == "account.cancel" || op == "account.out" || op == "cloud.switch" {
		d.approval.Store(nil)
	}
	if op == "account.start" || op == "account.wait" {
		var state struct {
			Phase    string
			Revision int
			FlowID   string
			Prompt   *approvalPrompt
		}
		if json.Unmarshal(value, &state) != nil {
			return nil, denied
		}
		if state.Prompt != nil {
			state.Prompt.FlowID = state.FlowID
		}
		if d.rememberApproval(state.Prompt) {
			if err := d.openApproval(ctx, w, state.Prompt); err != nil {
				if errors.Is(err, denied) && d.approval.CompareAndSwap(state.Prompt, nil) {
					d.host.requestContext(ctx, "account.cancel", "")
				}
				return nil, err
			}
		}
		return map[string]any{"phase": state.Phase, "revision": state.Revision}, nil
	}
	return value, nil
}

func main() {
	if os.Getenv("ORCA_BACKGROUND_LAUNCH") == "1" {
		return
	}
	mygo.App.SetName("Mygorca")
	configureUpdateTransport()
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	root, err := os.UserConfigDir()
	if err != nil {
		return
	}
	root = filepath.Join(root, "Mygorca")
	assets := filepath.Join(filepath.Dir(exe), "..", "Resources")
	d := &Desktop{}
	d.installLinks()
	var keep atomic.Bool
	mygo.Bind(d)
	// MyGo judges a failed update inside Run, before this host opens any profile data.
	mygo.App.WhenReady(func() { d.startDesktop(root, assets, &keep) })
	if err := mygo.App.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "Mygorca stopped unexpectedly")
	}
	if h := d.host; h != nil {
		if keep.Load() {
			h.conn.Close()
		} else {
			h.stop()
		}
	}
}

func (d *Desktop) startDesktop(root, assets string, keep *atomic.Bool) {
	d.voice.load(root)
	d.editors.load(root)
	h, err := recoverHost(root, assets)
	if err == nil && h == nil {
		h, err = startWithRecovery(root, assets, func(saved recovery) error {
			raw, err := json.Marshal(saved)
			if err != nil {
				return err
			}
			return secrets.Set(recoveryAccount, raw)
		})
	}
	if err != nil {
		mygo.App.WhenReady(func() {
			if errors.Is(err, portOccupied) && confirm(nil, "Choose a different local port?", err.Error()+". This changes the web origin. After reopening, use Host → Repair Local Pairing and reauthorize remote access.") {
				if _, replaceErr := choosePort(root); replaceErr == nil {
					mygo.App.Relaunch()
					return
				} else {
					err = replaceErr
				}
			}
			mygo.Dialog.Message(mygo.MessageOptions{Message: "Mygorca startup failed", Detail: err.Error()})
			mygo.App.Quit()
		})
		return
	}
	if h.diagnosticOnly {
		if confirm(nil, "Terminal health check failed. Stop the verified local host?", h.activity()+" Cancel to keep the host running. The desktop will stay disabled until the terminal check passes.") {
			h.stop()
		} else {
			h.disconnect()
		}
		mygo.App.Quit()
		return
	}
	if h.repairOnly {
		mygo.App.WhenReady(func() {
			if !h.idle() {
				mygo.Dialog.Message(mygo.MessageOptions{Message: "Local pairing was interrupted", Detail: "The host may have active work. Stop active tasks and reopen Mygorca to repair pairing."})
			} else if confirm(nil, "Repair interrupted local pairing?", "Mygorca will revoke the incomplete pairing and restart. Cancel to stop the idle host without issuing a new invitation.") {
				if _, err := h.request("host.repair", ""); err == nil {
					h.stop()
					mygo.App.Relaunch()
					return
				}
				mygo.Dialog.Message(mygo.MessageOptions{Message: "Local pairing repair failed", Detail: "Check storage permissions and available disk space, then reopen Mygorca."})
			}
			if h.idle() {
				h.stop()
			} else {
				h.conn.Close()
			}
			mygo.App.Quit()
		})
		return
	}
	d.root = root
	d.keep = keep
	d.host = h
	d.updates.init(h.cmd == nil)
	mygo.App.WhenReady(func() {
		material := loadWindowMaterial(root, mygo.Theme.Preferences().ReduceTransparency)
		d.windowMaterial = material
		opts := mygo.WindowOptions{Title: "Mygorca", URL: h.page, Width: 1280, Height: 820, Hidden: startHidden(), Page: mygo.PageOptions{TrustedOrigins: []string{h.origin}}}
		applyWindowMaterialOptions(&opts, material)
		opts.Page.PreloadScript += "window.__MYGO_AWAKE__=true;"
		w := mygo.NewWindow(opts)
		if material == windowMaterialBlur {
			w.SetActiveAppearance(true)
		}
		d.win.Store(w)
		d.guardPage(w)
		d.installMenu(w)
		d.installTray(w)
		w.OnClosed(func() {
			d.awake.stop()
			if d.win.CompareAndSwap(w, nil) {
				d.grants.clear()
				d.banners.release()
			}
		})
		w.OnClose(func(e *mygo.CloseEvent) {
			if !e.Quitting {
				e.PreventDefault()
				w.Hide()
			}
		})
		mygo.App.OnActivate(func(visible bool) {
			if !visible && d.win.Load() == w {
				w.Show()
			}
		})
		d.links.ready(d, w)
		d.startBackgroundUpdateChecks(w)
		mygo.Power.OnResume(func() {
			if d.authorized(w) {
				go w.Page().Eval("window.dispatchEvent(new Event('mygorca-resumed'))")
			}
		})
		mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
			if e.SessionEnding {
				d.awake.stop()
				d.quitting.Store(true)
				d.win.Store(nil)
				keep.Store(false)
				h.stop()
				return
			}
			if d.win.Load() == nil {
				d.awake.stop()
				d.quitting.Store(true)
				return
			}
			e.PreventDefault()
			if !d.lifecycle.TryLock() {
				return
			}
			go func() {
				defer d.lifecycle.Unlock()
				info := h.activity()
				if d.win.Load() != w {
					return
				}
				buttons := []string{"Cancel", "Stop and quit"}
				if committedBinding(root) {
					buttons = append(buttons, "Keep host running")
				}
				result, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Quit Mygorca?", Detail: info, Buttons: buttons, DefaultButton: 0, CancelButton: 0})
				if err == nil && result.Button > 0 && result.Button < len(buttons) && d.win.CompareAndSwap(w, nil) {
					keep.Store(result.Button == 2 && committedBinding(root))
					mygo.App.Quit()
				}
			}()
		})
		go d.watchHost(w, root, keep)
	})
}
