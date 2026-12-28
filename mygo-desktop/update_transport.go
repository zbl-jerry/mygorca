package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"
	"github.com/egoist/mygo/plugins/updater"
)

var updateOrigin, personalLeaf, personalFeed, personalKey string

type updateTransport struct {
	origin            string
	githubReleaseBase string
	base              http.RoundTripper
}

func githubReleasePrefix(feed string) string {
	u, err := url.Parse(feed)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" || u.RawPath != "" || !strings.EqualFold(u.Host, "github.com") {
		return ""
	}
	if strings.Contains(u.Path, "..") {
		return ""
	}
	cleaned := path.Clean(u.Path)
	parts := strings.Split(strings.TrimPrefix(cleaned, "/"), "/")
	if len(parts) < 3 || parts[0] == "" || parts[1] == "" || parts[2] != "releases" {
		return ""
	}
	if strings.EqualFold(parts[0], "stablyai") && strings.EqualFold(parts[1], "orca") {
		return ""
	}
	return "https://github.com/" + parts[0] + "/" + parts[1] + "/releases/"
}

func isGithubAssetHost(host string) bool {
	return strings.EqualFold(host, "release-assets.githubusercontent.com") ||
		strings.EqualFold(host, "objects.githubusercontent.com")
}

func (t updateTransport) allowedURL(u *url.URL) bool {
	if u == nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" || u.Host == "" {
		return false
	}
	if t.githubReleaseBase != "" {
		if u.RawPath != "" || strings.Contains(u.Path, "..") {
			return false
		}
		cleaned := path.Clean(u.Path)
		if strings.HasPrefix("https://"+strings.ToLower(u.Host)+strings.ToLower(cleaned), strings.ToLower(t.githubReleaseBase)) {
			return true
		}
		return isGithubAssetHost(u.Host)
	}
	return "https://"+u.Host == t.origin
}

func (t updateTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if !t.allowedURL(req.URL) {
		return nil, errors.New("untrusted update source")
	}
	return t.base.RoundTrip(req)
}

func updateClient(origin string, base http.RoundTripper) *http.Client {
	return updateClientForFeed(origin, "", base)
}

func updateClientForFeed(origin, feed string, base http.RoundTripper) *http.Client {
	ghPrefix := githubReleasePrefix(feed)
	transport := updateTransport{origin: origin, githubReleaseBase: ghPrefix, base: base}
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if ghPrefix == "" {
				return errors.New("update redirects are disabled")
			}
			if len(via) >= 4 {
				return errors.New("too many update redirects")
			}
			if !transport.allowedURL(req.URL) {
				return errors.New("untrusted update redirect")
			}
			return nil
		},
	}
}

func configureUpdateTransport() {
	client := updateClientForFeed(updateOrigin, personalFeed, netproxy.Transport().Clone())
	updater.SetHTTPClient(client)
	if personalFeed != "" {
		mygo.Updater.SetSource(personalSource{client})
	}
}

type personalSource struct{ client *http.Client }

func (s personalSource) Open(ctx context.Context, raw string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, errors.New("personal update unavailable")
	}
	return resp.Body, nil
}

// Authenticate the offer before showing a prompt or stopping the host.
func (s personalSource) Manifest(ctx context.Context, _ bool) (io.ReadCloser, error) {
	read := func(url string, limit int64) ([]byte, error) {
		r, err := s.Open(ctx, url)
		if err != nil {
			return nil, err
		}
		defer r.Close()
		return io.ReadAll(io.LimitReader(r, limit+1))
	}
	const maxSize = 1 << 20
	data, err := read(personalFeed, maxSize)
	if err != nil {
		return nil, err
	}
	sig, err := read(personalFeed+".sig", ed25519.SignatureSize)
	if err != nil {
		return nil, err
	}
	key, err := base64.StdEncoding.DecodeString(personalKey)
	if err != nil || len(key) != ed25519.PublicKeySize || len(data) > maxSize || !ed25519.Verify(key, data, sig) {
		return nil, errors.New("invalid personal update manifest signature")
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}
