// Compiled inside a private copy of the pinned MyGo module by verify-local-delta.sh.
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log"
	"os"

	"github.com/egoist/mygo/internal/update"
)

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func main() {
	oldDir, newDir, from, to := os.Args[1], os.Args[2], os.Args[3], os.Args[4]
	if update.Compare(from, to) >= 0 {
		log.Fatal("Expected a newer candidate")
	}
	public, private, err := ed25519.GenerateKey(nil)
	check(err)
	verify := func(data []byte, kind, base string) string {
		file := update.File{App: "com.mygorca.desktop", Kind: kind, Target: "darwin-arm64", Version: to, From: base}
		digest := sha256.Sum256(data)
		signature := update.SignFile(private, file, digest[:])
		check(update.VerifyFile(public, file, digest[:], signature))
		file.Version = from
		if update.VerifyFile(public, file, digest[:], signature) == nil {
			log.Fatal("Wrong target version accepted")
		}
		return fmt.Sprintf("%x", digest)
	}
	var delta, archive bytes.Buffer
	check(update.WriteDelta(&delta, from, to, oldDir, newDir, nil))
	patchDigest := verify(delta.Bytes(), "delta", from)
	apply := func(size int64, dest string) error {
		return update.ApplyDelta(bytes.NewReader(delta.Bytes()[:size]), size, from, to, oldDir, dest)
	}
	size := int64(delta.Len())
	check(apply(size, "patched.app"))
	if apply(size-1, "truncated.app") == nil {
		log.Fatal("Truncated delta accepted")
	}
	check(update.WriteArchive(&archive, newDir, []string{"Contents"}))
	fullDigest := verify(archive.Bytes(), "archive", "")
	fullSize := archive.Len()
	check(update.ExtractArchive(&archive, "restored.app"))
	check(json.NewEncoder(os.Stdout).Encode(map[string]any{
		"from": from, "to": to,
		"deltaBytes": size, "archiveBytes": fullSize,
		"deltaSHA256": patchDigest, "archiveSHA256": fullDigest,
		"signer": "ephemeral-test", "truncatedDeltaRejected": true, "wrongVersionRejected": true,
	}))
}
