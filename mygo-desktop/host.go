package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/egoist/mygo"
)

type readiness struct {
	Type                     string
	SchemaVersion            int
	RuntimeID, BoundEndpoint string
	Health                   struct {
		BuildVersion, BuildHash string
		TerminalDaemon          struct{ SelfTest struct{ OK bool } }
	}
	Pairing struct {
		Available                                  bool
		Scope, WebClientURL, URL, DeviceID, Reason string
	}
}

func (r readiness) page(origin string, paired bool) (string, error) {
	invalid := errors.New("invalid orcad readiness or terminal self-test")
	if r.Type != "orca_server_ready" || r.SchemaVersion != 1 || r.RuntimeID == "" || r.BoundEndpoint != "ws"+origin[4:] || !r.Health.TerminalDaemon.SelfTest.OK {
		return "", invalid
	}
	base := origin + "/web-index.html"
	p := r.Pairing
	if paired {
		if p.Available || p.Reason != "disabled_by_operator" {
			return "", invalid
		}
		return base, nil
	}
	if !p.Available || p.Scope != "runtime" || p.DeviceID == "" || p.URL == "" || !strings.HasPrefix(p.WebClientURL, base+"#pairing=") {
		return "", invalid
	}
	u, err := url.Parse(p.WebClientURL)
	if err != nil || u.Fragment != "pairing="+p.URL {
		return "", invalid
	}
	return p.WebClientURL, nil
}

const controlFrameBytes = 64 << 10

var portOccupied = errors.New("local port occupied")

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\+[a-f0-9]{12}$`)
var hashPattern = regexp.MustCompile(`^[a-f0-9]{16}$`)

// Keep the host directory name distinct from the `orcad` binary so a sibling `resources/` folder is not treated as a macOS shallow bundle.
const bundledOrcadDir = "orcad-runtime"

func bundledBuild(assets string) (string, string, error) {
	read := func(name string, pattern *regexp.Regexp) string {
		path := filepath.Join(assets, bundledOrcadDir, name)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			return ""
		}
		data, err := os.ReadFile(path)
		value := strings.TrimSuffix(string(data), "\n")
		if err != nil || !pattern.MatchString(value) {
			return ""
		}
		return value
	}
	version, hash := read(".version", versionPattern), read(".build-hash", hashPattern)
	if version == "" || hash == "" {
		return "", "", errors.New("missing or invalid bundled orcad build identity")
	}
	return version, hash, nil
}

func privatePath(path string, kind os.FileMode) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || int(stat.Uid) != os.Geteuid() || info.Mode().Type() != kind || info.Mode().Perm()&0077 != 0 {
		return errors.New("Mygorca requires private, user-owned host data")
	}
	return nil
}

func savedPort(root string) (string, error) {
	path := filepath.Join(root, "port")
	if err := privatePath(path, 0); err != nil {
		return "", err
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	n, err := strconv.ParseUint(string(b), 10, 16)
	if err != nil || n == 0 || strconv.FormatUint(n, 10) != string(b) {
		return "", errors.New("invalid saved Mygorca port")
	}
	return string(b), nil
}

func portFor(root string) (string, error) {
	port, err := savedPort(root)
	if os.IsNotExist(err) {
		return choosePort(root)
	}
	return port, err
}

func choosePort(root string) (string, error) {
	path := filepath.Join(root, "port")
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	defer l.Close()
	port := strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
	f, err := os.CreateTemp(root, "port-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.WriteString(port)
	if err := f.Close(); err != nil {
		return "", err
	}
	if writeErr != nil {
		return "", writeErr
	}
	return port, os.Rename(f.Name(), path)
}

type desktopBinding struct{ ProfileID, DeviceID, PendingOffer string }

type controlIdentity struct {
	Version                                             int
	RuntimeID, Profile, BoundEndpoint, Build, BuildHash string
	StartedAtMs                                         int64
	DeviceID                                            json.RawMessage
}

func (id controlIdentity) matchesBinding(binding desktopBinding) bool {
	if id.Profile != binding.ProfileID {
		return false
	}
	if binding.PendingOffer != "" {
		return string(id.DeviceID) == "null"
	}
	var device string
	return json.Unmarshal(id.DeviceID, &device) == nil && device != "" && device == binding.DeviceID
}

func readBinding(root string) (desktopBinding, error) {
	path := filepath.Join(root, "desktop-device.json")
	if err := privatePath(path, 0); err != nil {
		return desktopBinding{}, err
	}
	data, err := os.ReadFile(path)
	var binding desktopBinding
	if err != nil || json.Unmarshal(data, &binding) != nil || binding.ProfileID == "" || (binding.DeviceID == "") == (binding.PendingOffer == "") {
		return desktopBinding{}, errors.New("Invalid desktop pairing record")
	}
	return binding, nil
}

func committedBinding(root string) bool {
	binding, err := readBinding(root)
	return err == nil && binding.DeviceID != ""
}

type host struct {
	stopping                 atomic.Bool
	diagnosticOnly           bool
	disconnected             atomic.Bool
	stopOnce                 sync.Once
	repairOnly               bool
	cmd                      *exec.Cmd
	root, orcadPath          string
	env                      []string
	origin, page, generation string
	done                     chan struct{}
	conn                     net.Conn
	in                       *bufio.Reader
	mu                       sync.Mutex
	writeMu                  sync.Mutex
	seq                      int
	recovery                 recovery
}

func buildHostEnv(root, version string) []string {
	pool, _ := strconv.Atoi(os.Getenv("UV_THREADPOOL_SIZE"))
	env := append(os.Environ(), "UV_THREADPOOL_SIZE="+strconv.Itoa(max(pool, 16)), "ORCA_SELF_HOSTED=1", "ORCA_USER_DATA="+root, "ORCA_USER_DATA_PATH="+root, "ORCA_VERSION="+version, "MYGORCA_CONTROL=1")
	if os.Getenv("BUN_OPTIONS") == "" {
		env = append(env, "BUN_OPTIONS=--smol")
	}
	return env
}

var errAdoptedHostUpdate = errors.New("Update postponed: choose Stop and quit, then reopen Mygorca before updating a recovered host")

func (h *host) stopForUpdate(version string) error {
	// Only a child process can prove that the final checkpoint and cleanup succeeded.
	if h.cmd == nil {
		return errAdoptedHostUpdate
	}
	// Keep the control stream exclusive from the idle check through shutdown.
	h.mu.Lock()
	defer h.mu.Unlock()
	ack, err := h.requestLocked(context.Background(), "host.stopForUpdate", version)
	if err != nil {
		return errors.New("Update postponed: " + err.Error())
	}
	if string(ack) != "true" {
		return errors.New("Update postponed. Close tasks and forwarded ports, then retry when the host is idle")
	}
	defer h.disconnect()
	select {
	case <-h.done:
		if h.cmd.ProcessState != nil && h.cmd.ProcessState.Success() {
			h.stopping.Store(true)
			return nil
		}
	case <-time.After(20 * time.Second):
	}
	return errors.New("Update postponed because the local host did not stop cleanly")
}

func (h *host) stop() {
	h.stopOnce.Do(func() {
		h.stopping.Store(true)
		if h.cmd == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			finished := make(chan struct{})
			go func() {
				defer close(finished)
				// A login poll can still be waiting for a reply. Only shutdown may preempt it.
				if _, err := h.send(ctx, "host.stop", ""); err == nil {
					h.mu.Lock()
					defer h.mu.Unlock()
					h.in.ReadSlice('\n')
				}
			}()
			select {
			case <-finished:
			case <-ctx.Done():
			}
			h.disconnect()
			return
		}
		if h.conn != nil {
			h.disconnect()
		}
		h.cmd.Process.Signal(syscall.SIGTERM)
		select {
		case <-h.done:
		case <-time.After(8 * time.Second):
			h.cmd.Process.Kill()
		}
	})
}

func startWithRecovery(root, assets string, save func(recovery) error) (*host, error) {
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	if err := privatePath(root, os.ModeDir); err != nil {
		return nil, err
	}
	version, hash, err := bundledBuild(assets)
	if err != nil {
		return nil, err
	}
	port, err := portFor(root)
	if err != nil {
		return nil, err
	}
	probe, err := net.Listen("tcp4", "127.0.0.1:"+port)
	if err != nil {
		if errors.Is(err, syscall.EADDRINUSE) {
			return nil, fmt.Errorf("%w: %s. The saved pairing has not changed", portOccupied, port)
		}
		return nil, err
	}
	probe.Close()
	web := filepath.Join(assets, "renderer-web")
	expected, err := os.ReadFile(filepath.Join(web, "web-index.html"))
	if err != nil || len(expected) == 0 {
		return nil, errors.New("missing bundled web-index.html")
	}
	sock := filepath.Join(root, "control-"+rand.Text()[:10])
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: sock, Net: "unix"})
	if err != nil {
		return nil, err
	}
	defer listener.Close()
	if err = os.Chmod(sock, 0600); err != nil {
		return nil, err
	}
	deadline := time.Now().Add(90 * time.Second)
	listener.SetDeadline(deadline)
	secret := rand.Text()
	key := rand.Text()
	generation := rand.Text()
	args := []string{"--bind", "127.0.0.1", "--port", port, "--web-client-root", web, "--json"}
	binding, err := readBinding(root)
	paired := err == nil
	if paired {
		args = append(args, "--no-pairing")
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	orcadPath := filepath.Join(assets, bundledOrcadDir, "orcad")
	cmd := exec.Command(orcadPath, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Dir = root
	cmd.Stderr = io.Discard
	cmd.Env = buildHostEnv(root, version)
	bootstrap, _ := json.Marshal(map[string]string{"recoveryKey": key, "socket": sock, "secret": secret, "generation": generation})
	cmd.Stdin = bytes.NewReader(bootstrap)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	h := &host{repairOnly: binding.PendingOffer != "", cmd: cmd, root: root, orcadPath: orcadPath, env: cmd.Env, origin: "http://127.0.0.1:" + port, generation: generation, done: make(chan struct{})}
	ok := false
	defer func() {
		if !ok {
			h.stop()
		}
	}()
	result := make(chan readiness, 1)
	go func() {
		var r readiness
		if json.NewDecoder(io.LimitReader(out, 1<<20)).Decode(&r) != nil {
			r = readiness{}
		}
		result <- r
		io.Copy(io.Discard, out)
		cmd.Wait()
		close(h.done)
		listener.Close()
	}()
	var r readiness
	select {
	case r = <-result:
	case <-time.After(time.Until(deadline)):
		return nil, errors.New("orcad startup timed out")
	}
	if r.Health.BuildVersion != version || r.Health.BuildHash != hash {
		return nil, errors.New("orcad readiness does not match the bundled build")
	}
	h.page, err = r.page(h.origin, paired)
	if err != nil {
		return nil, err
	}
	conn, err := listener.AcceptUnix()
	if err != nil {
		return nil, err
	}
	h.conn = conn
	h.conn.SetDeadline(deadline)
	h.in = bufio.NewReaderSize(h.conn, controlFrameBytes)
	line, err := h.in.ReadSlice('\n')
	var hello struct {
		controlIdentity
		Secret, Generation string
	}
	if err != nil || json.Unmarshal(line, &hello) != nil || hello.Version != 1 || hello.Secret != secret || hello.Generation != generation || hello.RuntimeID != r.RuntimeID {
		return nil, errors.New("orcad control handshake refused")
	}
	current, err := readBinding(root)
	if err != nil || !hello.matchesBinding(current) || hello.BoundEndpoint != r.BoundEndpoint ||
		(paired && binding != current) || (!paired && current.PendingOffer != r.Pairing.DeviceID) ||
		hello.Build != version || hello.BuildHash != hash || hello.StartedAtMs <= 0 || hello.StartedAtMs > time.Now().UnixMilli() {
		return nil, errors.New("orcad control identity mismatch")
	}
	if err = h.verifyPage(expected); err != nil {
		return nil, err
	}
	h.recovery = recovery{
		Key: key, Generation: generation, Origin: h.origin, RuntimeID: r.RuntimeID,
		Profile: hello.Profile, StartedAtMs: hello.StartedAtMs, Build: version, BuildHash: hash,
	}
	if !h.ping() {
		return nil, errors.New("orcad did not confirm its runtime identity")
	}
	if save == nil || save(h.recovery) != nil {
		return nil, errors.New("Cannot store Mygorca host credentials in Keychain")
	}
	if ack, err := h.request("host.commit", ""); err != nil || string(ack) != "true" {
		return nil, errors.New("orcad did not confirm recovery setup")
	}
	if h.repairOnly {
		h.page = ""
	}
	ok = true
	return h, nil
}
func (h *host) verifyPage(expected []byte) error {
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Get(h.origin + "/web-index.html")
	if err != nil {
		return errors.New("orcad web client unavailable")
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, int64(len(expected)+1)))
	if err != nil || res.StatusCode != 200 || !bytes.Equal(body, expected) {
		return errors.New("unexpected orcad web client")
	}
	return nil
}

func (h *host) request(op, arg string) (json.RawMessage, error) {
	return h.requestContext(context.Background(), op, arg)
}

func (h *host) disconnect() {
	h.disconnected.Store(true)
	h.conn.Close()
}

func (h *host) send(ctx context.Context, op, arg string) (int, error) {
	h.writeMu.Lock()
	defer h.writeMu.Unlock()
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if h.disconnected.Load() || (h.stopping.Load() && op != "host.stop") {
		return 0, errors.New("lost private host connection")
	}
	if len(arg) >= controlFrameBytes {
		return 0, denied
	}
	frame, err := json.Marshal(map[string]any{"version": 1, "id": h.seq + 1, "generation": h.generation, "op": op, "arg": arg})
	if err != nil || len(frame) >= controlFrameBytes {
		return 0, denied
	}
	h.seq++
	timeout := 45 * time.Second
	if op == "host.ping" || op == "host.stop" {
		timeout = 5 * time.Second
	} else if op == "host.verifyUpdate" {
		timeout = 4 * time.Minute
	}
	if err := h.conn.SetDeadline(time.Now().Add(timeout)); err != nil {
		h.disconnect()
		return 0, err
	}
	if _, err := h.conn.Write(append(frame, '\n')); err != nil {
		h.disconnect()
		return 0, err
	}
	return h.seq, nil
}

func (h *host) requestContext(ctx context.Context, op, arg string) (json.RawMessage, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.requestLocked(ctx, op, arg)
}

func (h *host) requestLocked(ctx context.Context, op, arg string) (json.RawMessage, error) {
	id, err := h.send(ctx, op, arg)
	if err != nil {
		return nil, err
	}
	line, err := h.in.ReadSlice('\n')
	var reply struct {
		ID    int
		OK    *bool
		Value json.RawMessage
		Error string
	}
	if err != nil || json.Unmarshal(line, &reply) != nil || reply.ID != id || reply.OK == nil || (*reply.OK && reply.Value == nil) {
		h.disconnect()
		return nil, errors.New("lost private host connection")
	}
	if !*reply.OK {
		if reply.Error != "" {
			return nil, errors.New(reply.Error)
		}
		return nil, errors.New("operation refused by local host")
	}
	return reply.Value, nil
}

func (h *host) ping() bool {
	raw, err := h.request("host.ping", "")
	var runtimeID string
	if err != nil || json.Unmarshal(raw, &runtimeID) != nil || runtimeID == "" || runtimeID != h.recovery.RuntimeID {
		if !h.stopping.Load() {
			h.disconnect()
		}
		return false
	}
	return true
}

func (h *host) watch(onPairingFailure func(), onUpdateConfirmed func()) {
	needsConfirmation := updateOrigin != "" && previousBundlePending()
	var nextCheck time.Time
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-h.done:
			return
		case <-ticker.C:
			if h.stopping.Load() {
				if h.disconnected.Load() {
					return
				}
				continue
			}
			if !h.ping() {
				return
			}
			if needsConfirmation && time.Now().After(nextCheck) {
				if verified, err := h.request("host.verifyUpdate", mygo.App.Version()); err == nil && string(verified) == "true" {
					mygo.Updater.ConfirmStart()
					needsConfirmation = previousBundlePending()
					if !needsConfirmation && onUpdateConfirmed != nil {
						go onUpdateConfirmed()
					}
				}
				nextCheck = time.Now().Add(30 * time.Second)
			}
			if onPairingFailure != nil {
				raw, err := h.request("host.pairingFailed", "")
				if err == nil && string(raw) == "true" {
					go onPairingFailure()
					onPairingFailure = nil
				}
			}
		}
	}
}

type hostActivity struct {
	Terminals, Chats, Agents, RequestsInFlight *int
	Automations                                *bool
}

func (h *host) readActivity() *hostActivity {
	raw, err := h.request("host.activity", "")
	var state hostActivity
	if err != nil || json.Unmarshal(raw, &state) != nil || state.Terminals == nil || state.Chats == nil || state.Agents == nil || state.RequestsInFlight == nil || state.Automations == nil {
		return nil
	}
	return &state
}

func (h *host) idle() bool {
	state := h.readActivity()
	return state != nil && *state.Terminals == 0 && *state.Chats == 0 && *state.Agents == 0 && *state.RequestsInFlight == 0 && !*state.Automations
}

func (h *host) activity() string {
	state := h.readActivity()
	if state == nil {
		return "Activity unknown. Stopping the host may interrupt work."
	}
	automation := "idle"
	if *state.Automations {
		automation = "running"
	}
	return fmt.Sprintf("Stopping this host can interrupt work.\nTerminals: %d\nChat sessions: %d\nWorking agents: %d\nPending requests: %d\nAutomations: %s", *state.Terminals, *state.Chats, *state.Agents, *state.RequestsInFlight, automation)
}
