package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

type desktopNotifications struct {
	mu         sync.Mutex
	delivery   sync.Mutex
	generation uint64
	order      []string
	active     map[string]*mygo.Notification
	lastSound  time.Time
}

func (n *desktopNotifications) release() {
	n.mu.Lock()
	n.generation++
	active := n.active
	n.order, n.active = nil, nil
	n.mu.Unlock()
	for _, banner := range active {
		banner.Close()
	}
}

func (n *desktopNotifications) remove(id string) bool {
	banner := n.active[id]
	if banner == nil {
		return false
	}
	delete(n.active, id)
	i := slices.Index(n.order, id)
	n.order = slices.Delete(n.order, i, i+1)
	banner.Close()
	return true
}

func (n *desktopNotifications) request(ctx context.Context, op, arg string) (any, error) {
	switch op {
	case "notify.settings":
		switch runtime.GOOS {
		case "darwin":
			return nil, mygo.Shell.OpenExternal("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.mygorca.desktop")
		case "windows":
			return nil, mygo.Shell.OpenExternal("ms-settings:notifications")
		}
		return nil, errors.New("notification settings unavailable on this platform")
	case "notify.sound":
		return n.play(ctx, arg)
	}
	n.mu.Lock()
	generation := n.generation
	n.mu.Unlock()
	n.delivery.Lock()
	defer n.delivery.Unlock()
	if op == "notify" {
		var req struct {
			ID, Body string
			Silent   bool
		}
		if json.Unmarshal([]byte(arg), &req) != nil || req.ID == "" || len(req.ID) > 4096 || len(req.Body) > 8192 {
			return nil, denied
		}
		banner := mygo.NewNotification(mygo.NotificationOptions{ID: req.ID, Title: "Mygorca", Body: req.Body, Silent: req.Silent})
		if err := banner.ShowContext(ctx); err != nil {
			return nil, err
		}
		n.mu.Lock()
		defer n.mu.Unlock()
		if generation != n.generation {
			banner.Close()
			return nil, denied
		}
		if n.active == nil {
			n.active = make(map[string]*mygo.Notification)
		}
		if n.active[req.ID] == nil {
			if len(n.order) >= 256 {
				n.remove(n.order[0])
			}
			n.order = append(n.order, req.ID)
		}
		n.active[req.ID] = banner
		return nil, nil
	}
	var ids []string
	if json.Unmarshal([]byte(arg), &ids) != nil {
		return nil, denied
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if generation != n.generation {
		return nil, denied
	}
	count := 0
	for _, id := range ids {
		if n.remove(id) {
			count++
		}
	}
	return map[string]int{"dismissed": count}, nil
}

func (n *desktopNotifications) play(ctx context.Context, arg string) (any, error) {
	if runtime.GOOS != "darwin" {
		return nil, errors.New("notification audio unavailable on this platform")
	}
	var req struct {
		ID, Path string
		Volume   float64
		Force    bool
	}
	if json.Unmarshal([]byte(arg), &req) != nil || req.Volume < 0 || req.Volume > 100 {
		return nil, denied
	}
	fail := func(reason string) map[string]any { return map[string]any{"played": false, "reason": reason} }
	switch req.ID {
	case "two-tone", "bong", "thump", "blip", "sonar", "blop", "ding", "clack", "beep":
		exe, err := os.Executable()
		if err != nil {
			return nil, err
		}
		req.Path = filepath.Join(filepath.Dir(exe), "..", "Resources", "notification-sounds", req.ID+".mp3")
	case "custom":
		if !filepath.IsAbs(req.Path) || filepath.Clean(req.Path) != req.Path {
			return fail("invalid-path"), nil
		}
		if !slices.Contains(audioExtensions, strings.ToLower(strings.TrimPrefix(filepath.Ext(req.Path), "."))) {
			return fail("unsupported-type"), nil
		}
	default:
		return fail("missing-path"), nil
	}
	info, err := os.Lstat(req.Path)
	if err != nil || !info.Mode().IsRegular() {
		return fail("read-failed"), nil
	}
	if info.Size() > 10<<20 {
		return fail("too-large"), nil
	}
	n.mu.Lock()
	if !req.Force && time.Since(n.lastSound) < time.Second {
		n.mu.Unlock()
		return fail("deduped"), nil
	}
	n.lastSound = time.Now()
	n.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if exec.CommandContext(ctx, "/usr/bin/afplay", "-v", strconv.FormatFloat(req.Volume/100, 'f', -1, 64), req.Path).Run() != nil {
		return fail("playback-failed"), nil
	}
	return map[string]bool{"played": true}, nil
}
