// Compiled inside a private copy of the pinned MyGo module by personal-feed.mjs.
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"

	"github.com/egoist/mygo/internal/update"
)

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func main() {
	if os.Args[1] == "reconstruct" {
		for i := 2; i < len(os.Args); i += 5 {
			f, err := os.Open(os.Args[i])
			check(err)
			info, err := f.Stat()
			check(err)
			check(update.ApplyDelta(f, info.Size(), os.Args[i+1], os.Args[i+2], os.Args[i+3], os.Args[i+4]))
			check(f.Close())
		}
		return
	}
	const target = "darwin-arm64"
	dir, url, app, to := os.Args[1], os.Args[2], os.Args[4], os.Args[5]
	pub, err := update.ParsePublicKey(os.Args[3])
	check(err)
	raw, err := io.ReadAll(os.Stdin)
	check(err)
	private, err := update.ParsePrivateKey(string(raw))
	check(err)
	if !bytes.Equal(private, ed25519.NewKeyFromSeed(private.Seed())) || !private.Public().(ed25519.PublicKey).Equal(pub) {
		log.Fatal("Personal update key mismatch")
	}
	write := func(name, kind, from string, encode func(io.Writer) error) (int64, string, string) {
		f, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		check(err)
		h := sha256.New()
		check(encode(io.MultiWriter(f, h)))
		info, err := f.Stat()
		check(err)
		check(f.Close())
		if info.Size() <= 0 || info.Size() > update.MaxArchiveSize {
			log.Fatal("Unsupported update size")
		}
		file := update.File{App: "com.mygorca.desktop", Kind: kind, Target: target, Version: to, From: from}
		digest := h.Sum(nil)
		sig := update.SignFile(private, file, digest)
		check(update.VerifyFile(pub, file, digest, sig))
		return info.Size(), update.Sign(private, digest), sig
	}
	prefix := "mygorca-" + to + "-" + target
	name := prefix + ".tar.gz"
	m := struct {
		update.Manifest
		Bases map[string]string `json:"personalBases"`
	}{update.Manifest{Version: to, URL: url + name}, make(map[string]string)}
	m.Size, m.Signature, m.Signature2 = write(name, "archive", "", func(w io.Writer) error {
		return update.WriteArchive(w, filepath.Dir(app), []string{filepath.Base(app)})
	})
	for i := 6; i < len(os.Args); i += 2 {
		base, from := os.Args[i], os.Args[i+1]
		if update.Compare(from, to) >= 0 || m.Delta(from) != nil {
			log.Fatal("Expected a unique older delta base")
		}
		exe, err := os.ReadFile(filepath.Join(base, "Contents/MacOS/Mygorca"))
		check(err)
		m.Bases[from] = fmt.Sprintf("%x", sha256.Sum256(exe))
		name := prefix + "-from-" + from + ".delta"
		d := update.Delta{From: from, URL: url + name}
		d.Size, d.Signature, d.Signature2 = write(name, "delta", from, func(w io.Writer) error { return update.WriteDelta(w, from, to, base, app, nil) })
		m.Deltas = append(m.Deltas, d)
	}
	data, err := json.Marshal(m)
	check(err)
	manifest := filepath.Join(dir, update.ManifestName(target))
	check(os.WriteFile(manifest+".sig", ed25519.Sign(private, data), 0600))
	check(os.WriteFile(manifest, data, 0600))
}
