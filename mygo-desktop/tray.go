package main

import (
	_ "embed"
	"errors"
	"fmt"
	"sync"

	"github.com/egoist/mygo"
)

//go:embed tray_icon.png
var trayIconPNG []byte

type trayController struct {
	mu   sync.Mutex
	tray *mygo.Tray
}

func (d *Desktop) installTray(w *mygo.Window) {
	tray, err := mygo.NewTray(mygo.TrayOptions{
		ID:             "mygorca",
		Icon:           trayIconPNG,
		IconIsTemplate: true,
		ToolTip:        "Open Mygorca",
	})
	if err != nil {
		return
	}
	d.tray.mu.Lock()
	d.tray.tray = tray
	d.tray.mu.Unlock()

	tray.OnClick(func() {
		if d.win.Load() == w {
			w.Show()
		}
	})
	tray.OnMenuWillOpen(func() {
		go d.refreshTrayMenu(w)
	})
	d.applyTrayMenu(w, tray, "Host: running")
	go d.refreshTrayMenu(w)
}

func (d *Desktop) refreshTrayMenu(w *mygo.Window) {
	d.tray.mu.Lock()
	tray := d.tray.tray
	d.tray.mu.Unlock()
	if tray == nil || d.win.Load() != w {
		return
	}

	statusLabel := "Host: running"
	if state := d.host.readActivity(); state != nil {
		statusLabel = fmt.Sprintf("Host: %d terminals · %d chats · %d agents", *state.Terminals, *state.Chats, *state.Agents)
	} else if d.host.disconnected.Load() {
		statusLabel = "Host: disconnected"
	}
	d.applyTrayMenu(w, tray, statusLabel)
}

func (d *Desktop) applyTrayMenu(w *mygo.Window, tray *mygo.Tray, statusLabel string) {
	if tray == nil || d.win.Load() != w {
		return
	}

	updateSnapshot := d.updates.snapshot()
	tooltip := "Mygorca — " + statusLabel
	if summary := updateProgressSummary(updateSnapshot); summary != "" {
		tooltip = "Mygorca — " + summary
	}
	tray.SetToolTip(tooltip)

	action := func(label string, fn func() error) *mygo.MenuItem {
		return &mygo.MenuItem{
			Label: label,
			Click: func(*mygo.MenuItem, *mygo.Window) {
				go func() {
					if d.win.Load() != w {
						return
					}
					w.Show()
					if err := fn(); err != nil && !errors.Is(err, errUpdateCancelled) {
						mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Mygorca", Detail: err.Error()})
					}
				}()
			},
		}
	}

	items := []*mygo.MenuItem{
		{
			ID:    "show",
			Label: "Show Mygorca",
			Click: func(*mygo.MenuItem, *mygo.Window) {
				if d.win.Load() == w {
					w.Show()
				}
			},
		},
		{ID: "status", Label: statusLabel, Disabled: true},
		mygo.Separator(),
	}

	if summary := updateProgressSummary(updateSnapshot); updateSnapshot.Phase == "checking" || updateSnapshot.Phase == "installing" || updateSnapshot.Phase == "downloading" {
		items = append(items, &mygo.MenuItem{ID: "update", Label: summary, Disabled: true})
	} else if updateSnapshot.AvailableVersion != "" {
		item := action("Install Update "+updateSnapshot.AvailableVersion+"…", func() error {
			return d.checkUpdate(w)
		})
		item.ID = "update"
		item.Badge = "New"
		items = append(items, item)
	} else {
		item := action("Check for Updates…", func() error {
			return d.checkUpdate(w)
		})
		item.ID = "update"
		items = append(items, item)
	}

	items = append(items,
		action("Default Claude Profile…", func() error { return d.chooseClaudeProfile(w) }),
		action("Proxy Mode…", func() error { return d.configureProxy(w) }),
		mygo.Separator(),
		&mygo.MenuItem{
			ID:    "quit",
			Label: "Quit Mygorca",
			Click: func(*mygo.MenuItem, *mygo.Window) {
				mygo.App.Quit()
			},
		},
	)

	tray.SetMenu(mygo.NewMenu(items))
}
