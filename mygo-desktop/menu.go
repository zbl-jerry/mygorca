package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"time"

	"github.com/egoist/mygo"
)

func (d *Desktop) installMenu(w *mygo.Window) {
	item := func(label string, action func() error) *mygo.MenuItem {
		return &mygo.MenuItem{Label: label, Click: func(*mygo.MenuItem, *mygo.Window) {
			go func() {
				if d.win.Load() != w {
					return
				}
				if err := action(); err != nil && !errors.Is(err, errUpdateCancelled) {
					mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Mygorca", Detail: err.Error()})
				}
			}()
		}}
	}
	menus := []*mygo.MenuItem{
		item("Build Information", func() error {
			mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Mygorca " + mygo.App.Version(), Detail: fmt.Sprintf("Upstream %s\n%s\n%s", orcaUpstreamTag, commit, buildTime)})
			return nil
		}),
		item("Repair Local Pairing…", func() error {
			if !d.lifecycle.TryLock() {
				return nil
			}
			defer d.lifecycle.Unlock()
			if !d.host.idle() {
				return errors.New("Stop active tasks before replacing the local device key")
			}
			if !confirm(w, "Replace this Mac’s local pairing?", "Mygorca will revoke this device, disconnect forwarded ports and restart. You will need to import remote Relay hosts again.") || !d.authorized(w) {
				return nil
			}
			if _, err := d.host.request("host.repair", ""); err != nil {
				return err
			}
			if d.win.CompareAndSwap(w, nil) {
				mygo.App.Relaunch()
			}
			return nil
		}),
		item("Reopen Approval Page…", func() error { return d.openApproval(context.Background(), w, d.approval.Load()) }),
		item("Import Relay Pairing…", func() error {
			_, err := d.pick(context.Background(), w, "relay.import")
			return err
		}),
		item("Manage Relay Hosts…", func() error {
			data, err := d.host.request("relay.list", "")
			if err != nil {
				return err
			}
			var hosts []struct{ ID, Name string }
			if json.Unmarshal(data, &hosts) != nil {
				return denied
			}
			if len(hosts) == 0 {
				mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "No paired Relay hosts"})
				return nil
			}
			buttons := []string{"Cancel"}
			for _, host := range hosts {
				buttons = append(buttons, host.Name)
			}
			answer, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Select a Relay host to forget", Buttons: buttons, CancelButton: 0})
			if err != nil || answer.Button <= 0 || answer.Button > len(hosts) {
				return err
			}
			host := hosts[answer.Button-1]
			_, err = d.confirmChange(context.Background(), w, "relay.forget", host.ID)
			return err
		}),
		item("Default Claude Profile…", func() error { return d.chooseClaudeProfile(w) }),
		item("Proxy Mode…", func() error { return d.configureProxy(w) }),
		item("Install 'mygorca' CLI…", func() error { return installMygorcaCli(w) }),
		item("Start at Login…", func() error {
			enabled := !mygo.App.OpenAtLogin()
			if confirm(w, "Change start at login?", strconv.FormatBool(enabled)) && d.authorized(w) {
				return mygo.App.SetOpenAtLogin(enabled)
			}
			return nil
		}),
		item("Check for Updates…", func() error { return d.checkUpdate(w) }),
	}
	if runtime.GOOS == "darwin" {
		menus = append(menus,
			item("Register External Editor…", func() error { return d.registerCustomEditor(w) }),
			item("External Voice Input Presets…", func() error { return d.configureVoice(w) }),
		)
		w.OnBlur(d.voice.release)
		w.OnClose(func(*mygo.CloseEvent) { d.voice.release() })
		w.OnClosed(func() { d.voice.release() })
		mygo.App.OnBeforeQuit(func(*mygo.QuitEvent) { d.voice.release() })
	}
	mygo.App.SetMenu(mygo.NewMenu([]*mygo.MenuItem{{Role: mygo.RoleAppMenu}, {Role: mygo.RoleFileMenu}, {Role: mygo.RoleEditMenu}, {Role: mygo.RoleViewMenu}, {Label: "Host", Submenu: menus}, {Role: mygo.RoleWindowMenu}}))
}

var updateVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?$`)

func mygorcaCliPaths() (source, target string, err error) {
	cfgDir, err := os.UserConfigDir()
	if err != nil || !filepath.IsAbs(cfgDir) {
		return "", "", errors.New("Could not resolve Mygorca data directory")
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return "", "", errors.New("Could not resolve home directory")
	}
	return filepath.Join(cfgDir, "Mygorca", "cli", "bin", "mygorca"), filepath.Join(home, ".local", "bin", "mygorca"), nil
}

func mygorcaCliLauncherReady(source string) bool {
	info, err := os.Lstat(source)
	return err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0
}

func mygorcaCliStatus() string {
	source, target, err := mygorcaCliPaths()
	if err != nil {
		return "unavailable"
	}
	info, err := os.Lstat(target)
	if os.IsNotExist(err) {
		return "not_installed"
	}
	if err != nil {
		return "unavailable"
	}
	if info.Mode()&os.ModeSymlink == 0 {
		return "conflict"
	}
	link, err := os.Readlink(target)
	if err != nil {
		return "unavailable"
	}
	if link != source {
		return "conflict"
	}
	if !mygorcaCliLauncherReady(source) {
		return "unavailable"
	}
	return "installed"
}

func installMygorcaCli(w *mygo.Window) error {
	source, target, err := mygorcaCliPaths()
	if err != nil {
		return err
	}
	if !mygorcaCliLauncherReady(source) {
		return errors.New("Mygorca CLI launcher is not ready yet. Wait for the host to finish starting.")
	}
	if !confirm(w, "Install 'mygorca' CLI?", "Create symlink:\n"+target+" → "+source+"\n\nExisting 'orca' commands are left untouched.") {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
		return err
	}
	tmp := target + ".tmp-" + strconv.FormatInt(time.Now().UnixNano(), 10)
	if err := os.Symlink(source, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "'mygorca' CLI installed", Detail: "Installed at " + target + "\nEnsure ~/.local/bin is in your shell PATH."})
	return nil
}

func previousBundlePending() bool {
	exe, err := os.Executable()
	if err != nil {
		return true
	}
	exe, err = filepath.EvalSymlinks(exe)
	if err != nil {
		return true
	}
	bundle := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	if filepath.Ext(bundle) != ".app" {
		return true
	}
	_, err = os.Lstat(filepath.Join(filepath.Dir(bundle), "."+filepath.Base(bundle)+".previous"))
	return !os.IsNotExist(err)
}

var errUpdateCancelled = errors.New("Update cancelled")
var errUpdateBusy = errors.New("Another update or restart action is already in progress")

func (d *Desktop) checkUpdate(w *mygo.Window) error {
	if !mygo.Updater.Enabled() {
		return errors.New("This build has no signed update feed")
	}
	if !d.lifecycle.TryLock() {
		return errUpdateBusy
	}
	defer d.lifecycle.Unlock()
	if previousBundlePending() {
		return errors.New("The previous version is being kept until local pairing, terminal and Relay checks pass. Reopen with the original profile and hosts online before updating again")
	}
	d.updates.update(d, w, func(st *desktopUpdateState) {
		st.Phase = "checking"
		st.LastError = ""
	})
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	up, err := mygo.Updater.Check(ctx)
	now := time.Now().UTC().Format(time.RFC3339)
	if err != nil || (up != nil && !updateVersion.MatchString(up.Version)) {
		d.updates.update(d, w, func(st *desktopUpdateState) {
			st.Phase = "error"
			st.CheckedAt = now
			st.LastError = "Could not verify the update feed"
		})
		return errors.New("Could not verify the update feed")
	}
	if !d.authorized(w) {
		return denied
	}
	if up == nil {
		d.updates.update(d, w, func(st *desktopUpdateState) {
			st.Phase = "up-to-date"
			st.AvailableVersion = ""
			st.Notes = ""
			st.CheckedAt = now
			st.LastError = ""
		})
		go d.refreshTrayMenu(w)
		mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Mygorca is up to date"})
		return nil
	}
	d.updates.update(d, w, func(st *desktopUpdateState) {
		st.Phase = "available"
		st.AvailableVersion = up.Version
		st.Notes = up.Notes
		st.CheckedAt = now
		st.LastError = ""
	})
	go d.refreshTrayMenu(w)
	if d.host.cmd == nil {
		return errAdoptedHostUpdate
	}
	if !confirm(w, "Install Mygorca "+up.Version+" and restart?", d.host.activity()+"\nMygorca will stop all terminals on this host and shut down the host, save a private profile snapshot, then download and verify the update.") {
		return errUpdateCancelled
	}
	if !d.authorized(w) {
		return denied
	}
	d.updating.Store(true)
	defer d.updating.Store(false)
	d.updates.update(d, w, func(st *desktopUpdateState) {
		st.Phase = "installing"
		st.Downloaded = 0
		st.Total = 0
	})
	if err := d.host.stopForUpdate(up.Version); err != nil {
		d.updates.update(d, w, func(st *desktopUpdateState) {
			st.Phase = "available"
			st.LastError = err.Error()
		})
		return err
	}
	if d.win.Load() != w {
		return nil
	}
	install, stop := context.WithTimeout(context.Background(), 15*time.Minute)
	defer stop()
	err = installWithSnapshot(install, d.host.orcadPath, d.host.root, d.host.env, mygo.App.Version(), up.Version, func(ctx context.Context) error {
		if d.win.Load() != w || ctx.Err() != nil {
			return denied
		}
		return up.Install(ctx, func(downloaded, total int64) {
			d.updates.reportProgress(d, w, downloaded, total)
		})
	})
	if err != nil && d.win.Load() == w {
		d.updates.update(d, w, func(st *desktopUpdateState) {
			st.Phase = "error"
			st.LastError = err.Error()
		})
		mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Update interrupted", Detail: err.Error()})
	}
	if d.win.CompareAndSwap(w, nil) {
		mygo.App.Relaunch()
	}
	return nil
}

func (d *Desktop) pick(ctx context.Context, w *mygo.Window, op string) (any, error) {
	if !d.verified(ctx, w) {
		return nil, denied
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: w, Directory: op == "pick.directory", Filters: pickFilters(op)})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	if !d.verified(ctx, w) {
		return nil, denied
	}
	if op == "pick.icon" {
		return pickedIcon(paths[0])
	}
	if op != "relay.import" {
		return paths[0], nil
	}
	info, err := os.Lstat(paths[0])
	if err != nil || !info.Mode().IsRegular() || info.Size() > 8192 {
		return nil, denied
	}
	file, err := os.Open(paths[0])
	if err != nil {
		return nil, denied
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, denied
	}
	data, err := io.ReadAll(io.LimitReader(file, 8193))
	if err != nil || len(data) > 8192 {
		return nil, denied
	}
	return d.confirmChange(ctx, w, op, string(data))
}

func (d *Desktop) chooseClaudeProfile(w *mygo.Window) error {
	data, err := d.host.request("claude.choices", "")
	if err != nil {
		return err
	}
	var profiles []struct {
		ID, Name, Gateway string
		RouteRevision     int
		IsDefault         bool
	}
	if json.Unmarshal(data, &profiles) != nil {
		return denied
	}
	labels := []string{"Cancel", "Use CLI environment"}
	for _, profile := range profiles {
		label := profile.Name
		if profile.IsDefault {
			label += " (default)"
		}
		labels = append(labels, label)
	}
	choice, err := mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Default Claude profile on this Mac", Detail: "Applies to new chats only. Claude CLI handles authentication. Choose only a trusted gateway.", Buttons: labels, CancelButton: 0})
	if err != nil || choice.Button < 1 || choice.Button >= len(labels) {
		return err
	}
	payload := []byte(`{"id":null}`)
	detail := "New chats will use the CLI environment. Existing chats keep their current route."
	if choice.Button > 1 {
		p := profiles[choice.Button-2]
		detail = fmt.Sprintf("New chats will use %s at %s (route %d). Existing chats keep their current route.", p.Name, p.Gateway, p.RouteRevision)
		payload, err = json.Marshal(map[string]any{"id": p.ID, "routeRevision": p.RouteRevision})
		if err != nil {
			return err
		}
	}
	if !confirm(w, "Change the default for new Claude chats?", detail) || !d.authorized(w) {
		return nil
	}
	_, err = d.host.request("claude.default", string(payload))
	return err
}

func (d *Desktop) configureProxy(w *mygo.Window) error {
	ctx := context.Background()
	for d.verified(ctx, w) {
		data, err := d.host.request("settings.proxyStatus", "")
		var status string
		if err != nil || json.Unmarshal(data, &status) != nil || !d.authorized(w) {
			return denied
		}
		answer, err := mygo.Dialog.Message(mygo.MessageOptions{
			Parent: w, Message: "Proxy for new sessions on this Mac",
			Detail:  status + "\n\nExisting sessions keep their settings. Shell startup files, CLI settings and VPNs can change the route.",
			Buttons: []string{"Cancel", "Follow System", "Use Saved Manual Settings", "Disable Proxy", "Paste Manual Settings…", "Detect Again", "Test Connection…"}, CancelButton: 0,
		})
		if err != nil || answer.Button < 1 || answer.Button > 6 {
			return err
		}
		if answer.Button == 6 {
			return d.testProxy(ctx, w)
		}
		if answer.Button == 5 {
			continue
		}
		if !d.verified(ctx, w) {
			return denied
		}
		if answer.Button == 4 {
			return d.pasteManualProxy(ctx, w)
		}
		_, err = d.confirmChange(ctx, w, "settings.proxy", []string{"", "system", "manual", "disabled"}[answer.Button])
		if err != nil && answer.Button == 2 {
			return errors.New("Could not apply the saved proxy. Use Paste Manual Settings to configure an HTTP or HTTPS address")
		}
		return err
	}
	return denied
}

func (d *Desktop) testProxy(ctx context.Context, w *mygo.Window) error {
	if !d.approve(ctx, w, "Read a test address from the clipboard?", "Copy an HTTP or HTTPS address with just the host and optional port. You can review the destination before connecting.") {
		return nil
	}
	result, err := d.confirmChange(ctx, w, "settings.proxyTest", mygo.Clipboard.ReadText())
	var detail string
	if err != nil || json.Unmarshal(result, &detail) != nil || !d.verified(ctx, w) {
		return errors.New("Connection test canceled or unavailable. Use a self-hosted address without credentials, paths or query parameters")
	}
	_, err = mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Connection test on this Mac", Detail: detail})
	return err
}

func (d *Desktop) pasteManualProxy(ctx context.Context, w *mygo.Window) error {
	if !d.approve(ctx, w, "Read proxy settings from the clipboard?", "Copy an HTTP or HTTPS proxy URL with optional URL-encoded credentials, without a path or query. Optionally add comma-separated bypass hosts on a second line. Clear the clipboard after pasting credentials.\n\nhttp://127.0.0.1:8080\n.example.com,internal.local") {
		return nil
	}
	_, err := d.confirmChange(ctx, w, "settings.proxyManual", mygo.Clipboard.ReadText())
	if err != nil {
		return errors.New("Manual proxy change canceled or unavailable. Check the proxy URL, bypass hosts and host secret storage")
	}
	return nil
}
