package main

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// The UI thread owns the assertion; host reads must never block it.
type desktopAwake struct {
	revision    uint64
	mode        string
	unavailable bool
	cancel      context.CancelFunc
	release     func()
	expiry      *time.Timer
}

type awakeStatus struct {
	Mode        string `json:"mode"`
	Active      bool   `json:"active"`
	Unavailable bool   `json:"unavailable,omitempty"`
}

func (a *desktopAwake) status() awakeStatus {
	if a.mode == "" {
		return awakeStatus{Mode: "off"}
	}
	return awakeStatus{Mode: a.mode, Active: a.release != nil, Unavailable: a.unavailable}
}

func (a *desktopAwake) stop() {
	if a.cancel != nil {
		a.cancel()
	}
	a.dropHold()
	*a = desktopAwake{}
}

func (a *desktopAwake) dropHold() {
	if a.expiry != nil {
		a.expiry.Stop()
		a.expiry = nil
	}
	if a.release != nil {
		a.release()
		a.release = nil
	}
}

func (a *desktopAwake) replace(revision uint64, mode string) bool {
	if revision <= a.revision {
		return false
	}
	a.stop()
	a.revision = revision
	a.mode = mode
	return true
}

func (d *Desktop) shouldKeepAwake(ctx context.Context, mode string) (bool, error) {
	raw, err := d.host.requestContext(ctx, "host.shouldKeepAwake", mode)
	if err != nil || (string(raw) != "true" && string(raw) != "false") {
		return false, denied
	}
	return string(raw) == "true", nil
}

func (d *Desktop) setAwake(ctx context.Context, w *mygo.Window, arg string) error {
	key, request, ok := strings.Cut(arg, ":")
	revision, err := strconv.ParseUint(key, 10, 53)
	mode, display := strings.CutSuffix(request, "-display")
	if !ok || err != nil || revision == 0 || (request != "off" && mode != "auto" && mode != "on") {
		return denied
	}
	mygo.RunOnMain(func() {
		if ctx.Err() != nil || !d.authorized(w) {
			err = denied
			return
		}
		// MyGo dispatches bridge calls concurrently. Off must not wait behind a host read.
		if !d.awake.replace(revision, mode) {
			return
		}
		if mode != "off" {
			watch, cancel := context.WithCancel(context.Background())
			d.awake.cancel = cancel
			go d.watchAwake(watch, w, mode, display)
		}
		go w.Page().Eval("window.dispatchEvent(new Event('mygorca-awake-changed'))")
	})
	return err
}

func (a *desktopAwake) publish(w *mygo.Window, active, display, unavailable bool, ttl time.Duration) {
	previous := a.status()
	a.unavailable = unavailable
	if !active {
		a.dropHold()
	} else {
		if a.release == nil {
			a.release = mygo.Power.KeepAwake("Mygorca: Keep computer awake", display)
		}
		if a.expiry != nil {
			a.expiry.Stop()
		}
		// A different control operation can hold the socket for minutes. Never extend a stale grant.
		var expiry *time.Timer
		expiry = time.AfterFunc(ttl, func() {
			mygo.RunOnMain(func() {
				if a.expiry == expiry {
					a.publish(w, false, false, true, 0)
				}
			})
		})
		a.expiry = expiry
	}
	if a.status() != previous {
		go w.Page().Eval("window.dispatchEvent(new Event('mygorca-awake-changed'))")
		if unavailable {
			go w.Page().Eval("window.dispatchEvent(new Event('mygorca-awake-error'))")
		}
	}
}

// A hidden WebView can suspend its timers. Recheck the verified local host here instead.
func (d *Desktop) watchAwake(ctx context.Context, w *mygo.Window, mode string, display bool) {
	interval := 5 * time.Second
	if mode == "on" {
		interval = 30 * time.Second
	}
	for ctx.Err() == nil {
		active, err := d.shouldKeepAwake(ctx, mode)
		mygo.RunOnMain(func() {
			if ctx.Err() != nil {
				return
			}
			if !d.authorized(w) {
				d.awake.stop()
				return
			}
			d.awake.publish(w, active, display, err != nil, 2*interval)
		})
		select {
		case <-ctx.Done():
			return
		case <-time.After(interval):
		}
	}
}
