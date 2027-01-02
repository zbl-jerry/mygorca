package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

type desktopUpdateState struct {
	CurrentVersion        string `json:"currentVersion"`
	UpstreamTag           string `json:"upstreamTag"`
	Enabled               bool   `json:"enabled"`
	Phase                 string `json:"phase"`
	AvailableVersion      string `json:"availableVersion,omitempty"`
	Notes                 string `json:"notes,omitempty"`
	Downloaded            int64  `json:"downloaded,omitempty"`
	Total                 int64  `json:"total,omitempty"`
	CheckedAt             string `json:"checkedAt,omitempty"`
	LastError             string `json:"lastError,omitempty"`
	PreviousBundlePending bool   `json:"previousBundlePending"`
	RecoveryError         string `json:"recoveryError,omitempty"`
	AdoptedHost           bool   `json:"adoptedHost"`
}

type updateTracker struct {
	mu           sync.Mutex
	state        desktopUpdateState
	lastProgress time.Time
}

func (u *updateTracker) init(adoptedHost bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.state = desktopUpdateState{
		CurrentVersion:        mygo.App.Version(),
		UpstreamTag:           orcaUpstreamTag,
		Enabled:               mygo.Updater.Enabled(),
		Phase:                 "idle",
		PreviousBundlePending: previousBundlePending(),
		AdoptedHost:           adoptedHost,
	}
}

func (u *updateTracker) snapshot() desktopUpdateState {
	u.mu.Lock()
	defer u.mu.Unlock()
	s := u.state
	s.PreviousBundlePending = previousBundlePending()
	return s
}

func (u *updateTracker) update(d *Desktop, w *mygo.Window, fn func(*desktopUpdateState)) desktopUpdateState {
	u.mu.Lock()
	fn(&u.state)
	u.state.PreviousBundlePending = previousBundlePending()
	s := u.state
	u.mu.Unlock()
	d.emitUpdateState(w, s)
	d.showUpdateProgress(w, s)
	return s
}

func (u *updateTracker) reportProgress(d *Desktop, w *mygo.Window, downloaded, total int64) {
	now := time.Now()
	u.mu.Lock()
	shouldEmit := now.Sub(u.lastProgress) >= 200*time.Millisecond || (total > 0 && downloaded >= total)
	u.state.Phase = "downloading"
	u.state.Downloaded = downloaded
	u.state.Total = total
	s := u.state
	if shouldEmit {
		u.lastProgress = now
	}
	u.mu.Unlock()
	if shouldEmit {
		d.emitUpdateState(w, s)
		d.showUpdateProgress(w, s)
	}
}

func updateProgressSummary(s desktopUpdateState) string {
	percent := ""
	if s.Total > 0 && s.Downloaded > 0 {
		percent = fmt.Sprintf(" %d%%", min(100, int(math.Round(float64(s.Downloaded)/float64(s.Total)*100))))
	}
	switch s.Phase {
	case "checking":
		return "Checking for updates…"
	case "installing":
		return "Preparing update…"
	case "downloading":
		return "Downloading update" + percent + "…"
	case "available":
		if s.AvailableVersion != "" {
			return "Update " + s.AvailableVersion + " available"
		}
	case "up-to-date":
		return "Up to date"
	case "error":
		return "Update failed"
	}
	return ""
}

// Visible in the Dock and menu bar while an install runs, even if the page cannot paint.
func (d *Desktop) showUpdateProgress(w *mygo.Window, s desktopUpdateState) {
	if w != nil && d.win.Load() == w && !w.IsDestroyed() {
		switch {
		case s.Phase == "installing" && d.updating.Load():
			w.SetProgressBar(mygo.ProgressBar{State: mygo.ProgressIndeterminate})
		case s.Phase == "downloading":
			if s.Total > 0 && s.Downloaded > 0 {
				w.SetProgressBar(mygo.ProgressBar{Value: min(1, float64(s.Downloaded)/float64(s.Total))})
			} else {
				w.SetProgressBar(mygo.ProgressBar{State: mygo.ProgressIndeterminate})
			}
		default:
			w.SetProgressBar(mygo.ProgressBar{})
		}
	}
	go d.refreshTrayMenu(w)
}

func (d *Desktop) emitUpdateState(w *mygo.Window, s desktopUpdateState) {
	if w == nil || d.win.Load() != w || d.revoked.Load() || w.IsDestroyed() {
		return
	}
	if !d.updating.Load() && !d.authorized(w) {
		return
	}
	payload, err := json.Marshal(s)
	if err != nil {
		return
	}
	go w.Page().Eval("window.dispatchEvent(new CustomEvent('mygorca-update-state',{detail:" + string(payload) + "}))")
}

func (d *Desktop) checkUpdateSilently(ctx context.Context, w *mygo.Window) (desktopUpdateState, error) {
	if !mygo.Updater.Enabled() {
		s := d.updates.update(d, w, func(st *desktopUpdateState) {
			st.Enabled = false
			st.Phase = "idle"
		})
		return s, nil
	}
	if previousBundlePending() {
		s := d.updates.update(d, w, func(st *desktopUpdateState) {
			st.PreviousBundlePending = true
			st.Phase = "idle"
		})
		return s, nil
	}
	d.updates.update(d, w, func(st *desktopUpdateState) {
		st.Phase = "checking"
		st.LastError = ""
	})
	checkCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	up, err := mygo.Updater.Check(checkCtx)
	now := time.Now().UTC().Format(time.RFC3339)
	if err != nil || (up != nil && !updateVersion.MatchString(up.Version)) {
		msg := "Could not verify the update feed"
		s := d.updates.update(d, w, func(st *desktopUpdateState) {
			st.Phase = "error"
			st.CheckedAt = now
			st.LastError = msg
		})
		return s, errors.New(msg)
	}
	if up == nil {
		s := d.updates.update(d, w, func(st *desktopUpdateState) {
			st.Phase = "up-to-date"
			st.AvailableVersion = ""
			st.Notes = ""
			st.CheckedAt = now
			st.LastError = ""
		})
		go d.refreshTrayMenu(w)
		return s, nil
	}
	s := d.updates.update(d, w, func(st *desktopUpdateState) {
		st.Phase = "available"
		st.AvailableVersion = up.Version
		st.Notes = up.Notes
		st.CheckedAt = now
		st.LastError = ""
	})
	go d.refreshTrayMenu(w)
	return s, nil
}

func (d *Desktop) startBackgroundUpdateChecks(w *mygo.Window) {
	if !mygo.Updater.Enabled() {
		return
	}
	go func() {
		timer := time.NewTimer(20 * time.Second)
		defer timer.Stop()
		for {
			select {
			case <-d.host.done:
				return
			case <-timer.C:
				if d.quitting.Load() || d.win.Load() != w {
					return
				}
				if d.lifecycle.TryLock() {
					_, _ = d.checkUpdateSilently(context.Background(), w)
					d.lifecycle.Unlock()
				}
				timer.Reset(6 * time.Hour)
			}
		}
	}()
}

func (d *Desktop) retryUpdateRecovery(ctx context.Context, w *mygo.Window) (desktopUpdateState, error) {
	if !previousBundlePending() {
		s := d.updates.update(d, w, func(st *desktopUpdateState) {
			st.PreviousBundlePending = false
			st.RecoveryError = ""
		})
		return s, nil
	}
	verified, err := d.host.requestContext(ctx, "host.verifyUpdate", mygo.App.Version())
	if err != nil || string(verified) != "true" {
		msg := "Post-update verification failed. Ensure the original profile and all paired Relay hosts are online, then retry."
		s := d.updates.update(d, w, func(st *desktopUpdateState) {
			st.PreviousBundlePending = true
			st.RecoveryError = msg
		})
		return s, errors.New(msg)
	}
	mygo.Updater.ConfirmStart()
	s := d.updates.update(d, w, func(st *desktopUpdateState) {
		st.PreviousBundlePending = previousBundlePending()
		st.RecoveryError = ""
	})
	go d.refreshTrayMenu(w)
	return s, nil
}
