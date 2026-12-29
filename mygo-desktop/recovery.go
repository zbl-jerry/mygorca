package main

import (
	"bufio"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/egoist/mygo"
)

type recovery struct {
	Key, Generation, RuntimeID, Profile, Build, BuildHash, Origin string
	StartedAtMs                                                   int64
}

var generationPattern = regexp.MustCompile(`^[A-Za-z0-9]{24,}$`)
var recoverySocketPattern = regexp.MustCompile(`^r-[A-Za-z0-9]{12}$`)
var differentBuild = errors.New("A different Mygorca host is running. Reopen the matching version and choose Stop and quit before upgrading.")

var secrets = mygo.Secrets.Service("com.mygorca.desktop")

const recoveryAccount = "local-orcad"

func hasRecoverySocket(root string) (bool, error) {
	if err := privatePath(root, os.ModeDir); os.IsNotExist(err) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return false, err
	}
	found := false
	for _, entry := range entries {
		if !recoverySocketPattern.MatchString(entry.Name()) {
			continue
		}
		if err := privatePath(filepath.Join(root, entry.Name()), os.ModeSocket); err != nil {
			return false, err
		}
		found = true
	}
	return found, nil
}

func recoverHost(root, assets string) (*host, error) {
	if found, err := hasRecoverySocket(root); err != nil || !found {
		return nil, err
	}
	raw, err := secrets.Get(recoveryAccount)
	if errors.Is(err, mygo.ErrSecretNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, errors.New("Mygorca Keychain access unavailable")
	}
	var saved recovery
	if json.Unmarshal(raw, &saved) != nil {
		return nil, denied
	}
	return attach(root, assets, saved)
}

var controllerBusy = errors.New("Another Mygorca controller is active")

func attach(root, assets string, saved recovery) (*host, error) {
	if !generationPattern.MatchString(saved.Generation) || len(saved.Key) < 24 {
		return nil, denied
	}
	// A relaunch can reach the listener before the previous controller finishes draining.
	for attempt := 0; ; attempt++ {
		h, err := tryAttach(root, assets, saved)
		if !errors.Is(err, controllerBusy) || attempt >= 4 {
			return h, err
		}
		time.Sleep(50 * time.Millisecond << attempt)
	}
}

func tryAttach(root, assets string, saved recovery) (*host, error) {
	path := filepath.Join(root, "r-"+saved.Generation[:12])
	if err := privatePath(root, os.ModeDir); os.IsNotExist(err) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	if err := privatePath(path, os.ModeSocket); os.IsNotExist(err) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	c, err := net.DialTimeout("unix", path, 4*time.Second)
	if errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ECONNREFUSED) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok {
			c.Close()
		}
	}()
	version, hash, err := bundledBuild(assets)
	if err != nil {
		return nil, err
	}
	if saved.Build != version || saved.BuildHash != hash {
		return nil, differentBuild
	}
	port, err := savedPort(root)
	if err != nil || saved.Origin != "http://127.0.0.1:"+port || saved.RuntimeID == "" || saved.Profile == "" || saved.StartedAtMs <= 0 || saved.StartedAtMs > time.Now().UnixMilli() {
		return nil, errors.New("Mygorca recovery refused: invalid saved host identity")
	}
	c.SetDeadline(time.Now().Add(5 * time.Second))
	in := bufio.NewReaderSize(c, controlFrameBytes)
	line, err := in.ReadSlice('\n')
	if err == nil && string(line) == "BUSY\n" {
		return nil, controllerBusy
	}
	if err != nil || len(line) != 65 {
		return nil, errors.New("Mygorca recovery refused: challenge unavailable")
	}
	challenge := strings.TrimSpace(string(line))
	if _, err = hex.DecodeString(challenge); err != nil {
		return nil, errors.New("Mygorca recovery refused: invalid challenge")
	}
	var random [32]byte
	rand.Read(random[:])
	nonce := hex.EncodeToString(random[:])
	session := saved.Generation + ":" + challenge + ":" + nonce
	sign := func(s string) string {
		m := hmac.New(sha256.New, []byte(saved.Key))
		m.Write([]byte(s))
		return hex.EncodeToString(m.Sum(nil))
	}
	if err = json.NewEncoder(c).Encode(map[string]string{"nonce": nonce, "proof": sign("shell:" + session)}); err != nil {
		return nil, errors.New("Mygorca recovery refused: proof submission failed")
	}
	c.SetDeadline(time.Now().Add(12 * time.Second))
	line, err = in.ReadSlice('\n')
	var reply struct{ Identity, Proof string }
	if err != nil || json.Unmarshal(line, &reply) != nil || !hmac.Equal([]byte(reply.Proof), []byte(sign("host:"+session+":"+reply.Identity))) {
		return nil, errors.New("Mygorca recovery refused: invalid host proof")
	}
	var identity struct {
		controlIdentity
		Healthy *bool
	}
	binding, err := readBinding(root)
	if err != nil || json.Unmarshal([]byte(reply.Identity), &identity) != nil || identity.Version != 1 || identity.Healthy == nil ||
		!identity.matchesBinding(binding) || identity.Profile != saved.Profile ||
		identity.RuntimeID != saved.RuntimeID || identity.StartedAtMs != saved.StartedAtMs || identity.BoundEndpoint != "ws"+saved.Origin[4:] {
		return nil, errors.New("Mygorca recovery refused: profile, device or runtime changed")
	}
	if identity.Build != version || identity.BuildHash != hash {
		return nil, differentBuild
	}
	h := &host{recovery: saved, root: root, orcadPath: filepath.Join(assets, bundledOrcadDir, "orcad"), env: buildHostEnv(root, version), conn: c, in: in, generation: session, origin: saved.Origin, page: saved.Origin + "/web-index.html", done: make(chan struct{})}
	expected, err := os.ReadFile(filepath.Join(assets, "renderer-web", "web-index.html"))
	if err != nil || len(expected) == 0 || h.verifyPage(expected) != nil {
		return nil, differentBuild
	}
	if !h.ping() {
		return nil, errors.New("Mygorca recovery refused: host ping failed")
	}
	if !*identity.Healthy {
		h.diagnosticOnly = true
		h.page = ""
	} else if binding.PendingOffer != "" {
		h.repairOnly = true
		h.page = ""
	}
	ok = true
	return h, nil
}
