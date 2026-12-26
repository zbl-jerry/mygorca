package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

var snapshotUnavailable = errors.New("Could not create and verify a private profile snapshot. Close other profile tools and check available disk space. Mygorca will reopen the current version.")

type snapshotInstall struct {
	context.Context
	pipes []*os.File
}

// The pinned MyGo installer passes both descriptors to its after-exit helper once.
func (s *snapshotInstall) SnapshotPipes() []*os.File {
	pipes := s.pipes
	s.pipes = nil
	return pipes
}

func installWithSnapshot(ctx context.Context, orcadPath, dir string, env []string, current, target string, install func(context.Context) error) error {
	if orcadPath == "" || dir == "" {
		return snapshotUnavailable
	}
	cmd := exec.Command(orcadPath, "--mygorca-update-snapshot", current, target)
	cmd.Dir, cmd.Env = dir, env
	// Keep parent descriptors separate from cmd.Wait while the installer duplicates them.
	input, stdin, err := os.Pipe()
	if err != nil {
		return snapshotUnavailable
	}
	defer stdin.Close()
	stdout, output, err := os.Pipe()
	if err != nil {
		input.Close()
		return snapshotUnavailable
	}
	defer stdout.Close()
	cmd.Stdin, cmd.Stdout = input, output
	err = cmd.Start()
	input.Close()
	output.Close()
	if err != nil {
		return snapshotUnavailable
	}
	kill := func() { _ = cmd.Process.Kill() }
	stopKill := context.AfterFunc(ctx, kill)
	defer stopKill()
	const ready = "MYGORCA_SNAPSHOT_READY\n"
	line := make([]byte, len(ready))
	if _, err := io.ReadFull(stdout, line); err != nil || string(line) != ready {
		kill()
		cmd.Wait()
		return snapshotUnavailable
	}

	installCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	exited := make(chan struct{})
	go func() {
		cmd.Wait()
		cancel()
		close(exited)
	}()
	guard := &snapshotInstall{installCtx, []*os.File{stdin, stdout}}
	err = install(guard)
	if err == nil && guard.pipes == nil && stopKill() && guard.Err() == nil {
		// Only the helper may request a swap after the desktop process exits.
		if _, err = io.WriteString(stdin, "ARM\n"); err == nil {
			return nil
		}
	}
	stdin.Close()
	select {
	case <-exited:
	case <-time.After(5 * time.Second):
		kill()
	}
	return errors.New("Installation or snapshot handoff failed. The existing application and profile have been preserved. Reopen Mygorca if needed.")
}

func (s *snapshotInstall) VerifyBundles(current, next, version string) error {
	if personalFeed == "" {
		return nil
	}
	requirement := `-R=identifier "com.mygorca.desktop" and certificate leaf = H"` + personalLeaf + `"`
	var policy []byte
	for _, item := range []struct{ app, version string }{{current, mygo.App.Version()}, {next, version}} {
		if err := exec.CommandContext(s, "/usr/bin/codesign", "--verify", "--strict", "--deep", "--all-architectures", requirement, item.app).Run(); err != nil {
			return err
		}
		info := filepath.Join(item.app, "Contents/Info.plist")
		v, err := exec.CommandContext(s, "/usr/bin/plutil", "-extract", "CFBundleVersion", "raw", info).Output()
		if err != nil || strings.TrimSpace(string(v)) != item.version {
			return errors.New("unexpected update bundle version")
		}
		data, err := os.ReadFile(filepath.Join(item.app, "Contents/Resources/personal-update.json"))
		if err != nil || len(data) == 0 || (policy != nil && !bytes.Equal(policy, data)) {
			return errors.New("personal update policy changed")
		}
		policy = data
	}
	return nil
}
