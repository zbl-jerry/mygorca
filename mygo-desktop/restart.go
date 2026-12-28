package main

import (
	"crypto/sha256"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
)

const retryFlag = "--mygorca-host-retry="
const hiddenFlag = "--mygorca-hidden"

func crashRetry(args []string, uptime time.Duration) (int, time.Duration) {
	attempt := 0
	if uptime < 2*time.Minute {
		for _, arg := range args {
			if value, ok := strings.CutPrefix(arg, retryFlag); ok {
				count, err := strconv.Atoi(value)
				if err != nil || count < 0 || count >= 3 {
					return 0, 0
				}
				attempt = count
			}
		}
	}
	return attempt + 1, time.Second << attempt
}

func (h *host) crashed() bool {
	if h.cmd == nil {
		return false
	}
	// The control socket can close just before Wait publishes the exit status.
	select {
	case <-h.done:
		return h.cmd.ProcessState != nil && !h.cmd.ProcessState.Success()
	case <-time.After(time.Second):
		return false
	}
}

func startHidden() bool {
	return mygo.App.WasOpenedAtLogin() || slices.Contains(os.Args[1:], hiddenFlag)
}

func (d *Desktop) guardPage(w *mygo.Window) {
	initial := sha256.Sum256([]byte(d.host.page))
	d.host.page = ""
	clean := d.host.origin + "/web-index.html"
	revoke := func() {
		if d.win.Load() == w && d.revoked.CompareAndSwap(false, true) {
			d.approval.Store(nil)
			d.grants.clear()
			d.awake.stop()
			d.voice.release()
			d.banners.release()
			d.host.disconnect()
		}
	}
	w.Page().SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
	w.Page().OnWillNavigate(func(e *mygo.NavigateEvent) { e.PreventDefault() })
	w.Page().OnDidNavigate(func(target string) {
		d.grants.clear()
		d.awake.stop()
		d.voice.release()
		d.banners.release()
		if target != clean && sha256.Sum256([]byte(target)) != initial {
			revoke()
			w.Page().Stop()
		}
		initial = [sha256.Size]byte{}
	})
	w.Page().OnRenderProcessGone(func(string) { revoke() })
}

func (d *Desktop) watchHost(w *mygo.Window, root string, keep *atomic.Bool) {
	started := time.Now()
	h := d.host
	h.watch(func() {
		if d.authorized(w) {
			mygo.Dialog.Message(mygo.MessageOptions{Parent: w, Message: "Local pairing could not be saved", Detail: "Check storage permissions and free space, then choose Host → Repair Local Pairing."})
		}
	}, func() {
		d.updates.update(d, w, func(st *desktopUpdateState) {
			st.PreviousBundlePending = previousBundlePending()
			st.RecoveryError = ""
		})
		d.refreshTrayMenu(w)
	})
	mygo.RunOnMain(d.awake.stop)
	// An update may still be reading the final reply when the process exits.
	d.lifecycle.Lock()
	defer d.lifecycle.Unlock()
	if h.stopping.Load() {
		return
	}
	h.disconnect()
	d.voice.release()
	d.banners.release()
	if !d.win.CompareAndSwap(w, nil) {
		return
	}
	keep.Store(true)
	detail := "The private connection closed."
	if d.revoked.Load() {
		detail = "The desktop page was replaced or stopped responding."
	} else if h.crashed() {
		detail = "The local host exited unexpectedly."
		if committedBinding(root) {
			attempt, delay := crashRetry(os.Args[1:], time.Since(started))
			if attempt != 0 {
				time.Sleep(delay)
				if !d.quitting.Load() && !w.IsDestroyed() {
					args := []string{retryFlag + strconv.Itoa(attempt)}
					if !w.IsVisible() {
						args = append(args, hiddenFlag)
					}
					mygo.App.Relaunch(args...)
				}
				return
			}
			detail += " Automatic restart stopped after three attempts."
		}
	}
	if d.quitting.Load() || w.IsDestroyed() {
		return
	}
	if confirm(w, "Desktop access disabled. Reopen Mygorca?", detail+" Reopening will verify the host again. In-process terminals may have stopped. Commands will not be replayed.") {
		mygo.App.Relaunch(retryFlag + "0")
	} else {
		mygo.App.Quit()
	}
}
