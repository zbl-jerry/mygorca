package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestUpdateStop(t *testing.T) {
	local, peer := net.Pipe()
	defer local.Close()
	h := &host{conn: local, in: bufio.NewReader(local), generation: "session", recovery: recovery{RuntimeID: "alive"}}
	if !errors.Is(h.stopForUpdate("0.1.19"), errAdoptedHostUpdate) || h.seq != 0 {
		t.Fatal("the shell must not stop a recovered host for an update")
	}
	h.cmd = exec.Command(os.Args[0], "-test.run=^$")
	h.done = make(chan struct{})
	go func() {
		defer peer.Close()
		in, out := json.NewDecoder(peer), json.NewEncoder(peer)
		for i, step := range []struct {
			op, arg string
			value   any
		}{
			{"host.stopForUpdate", "0.1.19", false},
			{"host.ping", "", "alive"},
			{"host.stopForUpdate", "0.1.19", true},
		} {
			var req struct {
				ID      int
				Op, Arg string
			}
			if in.Decode(&req) != nil || req.ID != i+1 || req.Op != step.op || req.Arg != step.arg {
				t.Errorf("unexpected control frame %d: %+v", i, req)
				return
			}
			if step.value == true {
				if err := h.cmd.Run(); err != nil {
					t.Error(err)
				}
				close(h.done)
			}
			out.Encode(map[string]any{"id": req.ID, "ok": true, "value": step.value})
		}
	}()
	if h.stopForUpdate("0.1.19") == nil || !h.ping() {
		t.Fatal("busy host must remain available after refusing an update")
	}
	if err := h.stopForUpdate("0.1.19"); err != nil || !h.stopping.Load() || !h.disconnected.Load() {
		t.Fatal("expected acknowledged, clean shutdown", err)
	}
}

func TestControlFrameLimitPreservesSequence(t *testing.T) {
	local, peer := net.Pipe()
	defer local.Close()
	defer peer.Close()
	h := &host{conn: local, in: bufio.NewReaderSize(local, 65536), generation: "session"}
	go func() {
		var req struct {
			ID int
			Op string
		}
		if json.NewDecoder(peer).Decode(&req) == nil && req.ID == 1 && req.Op == "host.ping" {
			peer.Write([]byte(`{"id":1,"ok":true,"value":"alive"}` + "\n"))
		}
		peer.Close()
	}()
	if _, err := h.request("claude.list", strings.Repeat(`"`, 32768)); err == nil || h.seq != 0 || h.disconnected.Load() {
		t.Fatal("an oversized encoded request must be refused without consuming a sequence number")
	}
	if result, err := h.request("host.ping", ""); err != nil || string(result) != `"alive"` {
		t.Fatal("control stream did not survive the rejected request", err)
	}
}

func TestRejectUntrustedStartup(t *testing.T) {
	const origin = "http://127.0.0.1:7194"
	r := readiness{Type: "orca_server_ready", SchemaVersion: 1, RuntimeID: "runtime", BoundEndpoint: "ws://127.0.0.1:7194"}
	r.Health.TerminalDaemon.SelfTest.OK = true
	r.Pairing.Available = true
	r.Pairing.Scope = "runtime"
	r.Pairing.DeviceID = "id"
	r.Pairing.URL = "orca://pair?token=testing"
	r.Pairing.WebClientURL = origin + "/web-index.html#pairing=orca%3A%2F%2Fpair%3Ftoken%3Dtesting"
	if _, err := r.page(origin, false); err != nil {
		t.Fatal(err)
	}
	if _, err := r.page(origin, true); err == nil {
		t.Fatal("offered a second pairing")
	}
	for _, attack := range []string{"http://127.0.0.1:7195", "https://127.0.0.1:7194", "http://127.0.0.1:7194@evil.example"} {
		copy := r
		copy.Pairing.WebClientURL = strings.Replace(r.Pairing.WebClientURL, origin, attack, 1)
		if _, err := copy.page(origin, false); err == nil {
			t.Fatal("accepted untrusted origin")
		}
	}
	binding := desktopBinding{ProfileID: "profile", DeviceID: "desktop"}
	id := controlIdentity{Profile: "profile", DeviceID: []byte(`"desktop"`)}
	if !id.matchesBinding(binding) {
		t.Fatal("rejected the bound desktop")
	}
	binding.DeviceID = "other"
	if id.matchesBinding(binding) {
		t.Fatal("accepted the wrong desktop")
	}
	binding = desktopBinding{ProfileID: "profile", PendingOffer: "pending"}
	if id.matchesBinding(binding) {
		t.Fatal("accepted a committed device during pending pairing")
	}
	id.DeviceID = []byte("null")
	if !id.matchesBinding(binding) {
		t.Fatal("rejected pending pairing recovery")
	}
	r.Health.TerminalDaemon.SelfTest.OK = false
	if _, err := r.page(origin, false); err == nil {
		t.Fatal("accepted broken daemon")
	}
}

func start(root, assets string) (*host, error) {
	return startWithRecovery(root, assets, func(recovery) error { return nil })
}

func TestRecoverySocketBoundary(t *testing.T) {
	root, err := os.MkdirTemp("/tmp", "mygo-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	if found, err := hasRecoverySocket(filepath.Join(root, "missing")); err != nil || found {
		t.Fatal("unexpected recovery candidate for missing directory", err)
	}
	if err := os.Chmod(root, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := hasRecoverySocket(root); err == nil {
		t.Fatal("accepted non-private recovery directory")
	}
	if err := os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "r-short"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if found, err := hasRecoverySocket(root); err != nil || found {
		t.Fatal("unexpected recovery candidate", err)
	}
	path := filepath.Join(root, "r-Ab0123456789")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if found, err := hasRecoverySocket(root); err != nil || !found {
		t.Fatal("missed private recovery socket", err)
	}
	if err := os.Symlink(path, filepath.Join(root, "r-Zb0123456789")); err != nil {
		t.Fatal(err)
	}
	if _, err := hasRecoverySocket(root); err == nil {
		t.Fatal("accepted symlink alongside private recovery socket")
	}
}

func TestBundledHost(t *testing.T) {
	assets := os.Getenv("MYGORCA_SMOKE_RESOURCES")
	if assets == "" {
		t.Skip("set MYGORCA_SMOKE_RESOURCES to bundled resources")
	}
	root, err := os.MkdirTemp("/tmp", "mygo-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("HOME", root)
	h, err := start(root, assets)
	if err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	if second, err := start(root, assets); err == nil {
		second.stop()
		t.Fatal("duplicate startup on an occupied port")
	}
	if _, err = h.request("settings.proxy", "disabled"); err == nil {
		t.Fatal("unpaired write succeeded")
	}
	if _, err = h.request("unknown", ""); err == nil {
		t.Fatal("unexpected control operation")
	}
	if _, err := h.request("host.activity", ""); err != nil {
		t.Fatal(err)
	}
	if committedBinding(root) || h.repairOnly || !strings.Contains(h.page, "#pairing=") {
		t.Fatal("fresh invitation must not authorize keeping a host")
	}
	if second, err := attach(root, assets, h.recovery); err == nil || second != nil {
		t.Fatal("concurrent control admitted")
	}
	h.conn.Close()
	wrong := h.recovery
	wrong.Key = strings.Repeat("x", 26)
	if _, err := attach(root, assets, wrong); err == nil {
		t.Fatal("wrong recovery key accepted")
	}
	other := t.TempDir()
	if err := os.Symlink(filepath.Join(assets, "renderer-web"), filepath.Join(other, "renderer-web")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(other, bundledOrcadDir), 0700); err != nil {
		t.Fatal(err)
	}
	for _, build := range []struct{ version, hash string }{
		{"999.0.0+0123456789ab", h.recovery.BuildHash},
		{h.recovery.Build, "0123456789abcdef"},
	} {
		for name, value := range map[string]string{".version": build.version, ".build-hash": build.hash} {
			if err := os.WriteFile(filepath.Join(other, bundledOrcadDir, name), []byte(value+"\n"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		if otherHost, err := attach(root, other, h.recovery); otherHost != nil || !errors.Is(err, differentBuild) {
			t.Fatal("identical HTML must not permit recovery across orcad builds", err)
		}
	}
	resumed, err := attach(root, assets, h.recovery)
	if err != nil || resumed == nil {
		t.Fatal("recovery failed", err)
	}
	defer resumed.conn.Close()
	if !resumed.repairOnly || resumed.page != "" || committedBinding(root) {
		t.Fatal("interrupted pairing gave warm controller desktop access")
	}
	if _, err := resumed.request("host.ping", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := resumed.request("settings.proxy", "disabled"); err == nil {
		t.Fatal("reattachment granted Web permissions")
	}
	resumed.stop()
	select {
	case <-h.done:
	case <-time.After(15 * time.Second):
		t.Fatal("verified controller could not stop the original host")
	}

	cold, err := start(root, assets)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.stop()
	if !cold.repairOnly || cold.page != "" || committedBinding(root) {
		t.Fatal("cold start reissued an incomplete invitation")
	}
	if _, err := cold.request("settings.proxy", "disabled"); err == nil {
		t.Fatal("cold recovery granted Web permissions")
	}
	if _, err := cold.request("host.repair", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(root, "desktop-device.json")); !os.IsNotExist(err) {
		t.Fatal("repair left incomplete binding")
	}
}

func TestCrashRetryLimit(t *testing.T) {
	args := []string{}
	for index, expected := range []time.Duration{time.Second, 2 * time.Second, 4 * time.Second} {
		next, delay := crashRetry(args, time.Second)
		if next != index+1 || delay != expected {
			t.Fatal("invalid crash retry", next, delay)
		}
		args = []string{retryFlag + strconv.Itoa(next), hiddenFlag}
	}
	if next, _ := crashRetry(args, time.Minute); next != 0 {
		t.Fatal("continued a crash loop")
	}
	if next, _ := crashRetry(args, 2*time.Minute); next != 1 {
		t.Fatal("stable host did not reset crash budget")
	}
}

func TestRecoveredHostStopInterruptsPendingCall(t *testing.T) {
	client, server := net.Pipe()
	defer server.Close()
	defer client.Close()
	h := &host{generation: "resumed", conn: client, in: bufio.NewReader(client)}
	read := json.NewDecoder(server)
	var frame struct {
		ID             int
		Generation, Op string
	}
	pending := make(chan error, 1)
	go func() { _, err := h.request("account.wait", "1"); pending <- err }()
	if read.Decode(&frame) != nil || frame.ID != 1 || frame.Op != "account.wait" {
		t.Fatal("missing pending poll")
	}
	stopped := make(chan struct{})
	go func() { h.stop(); close(stopped) }()
	if read.Decode(&frame) != nil || frame.ID != 2 || frame.Op != "host.stop" || frame.Generation != "resumed" {
		t.Fatal("the pending poll blocked authenticated shutdown")
	}
	server.Close()
	<-stopped
	if <-pending == nil || !h.disconnected.Load() {
		t.Fatal("pending request survived shutdown")
	}
}
