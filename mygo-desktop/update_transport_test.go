package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUpdateOrigin(t *testing.T) {
	other := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("contacted another update origin")
	}))
	defer other.Close()
	feed := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest":
			w.WriteHeader(http.StatusOK)
		case "/redirect":
			http.Redirect(w, r, "/archive", http.StatusFound)
		default:
			t.Error("unexpected update request", r.URL.Path)
		}
	}))
	defer feed.Close()
	client := updateClient(feed.URL, feed.Client().Transport)
	resp, err := client.Get(feed.URL + "/manifest")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	for _, raw := range []string{
		other.URL + "/delta",
		feed.URL + "/redirect",
		strings.Replace(feed.URL, "https://", "https://user@", 1) + "/archive",
		strings.Replace(feed.URL, "https:", "http:", 1),
	} {
		if resp, err := client.Get(raw); err == nil {
			resp.Body.Close()
			t.Error("accepted untrusted update request", raw)
		}
	}
}

func TestGithubReleaseUpdateTransport(t *testing.T) {
	if got := githubReleasePrefix("https://github.com/stablyai/orca/releases/latest/download/update-darwin-arm64.json"); got != "" {
		t.Fatalf("expected upstream repo rejection, got %q", got)
	}
	feed := "https://github.com/zbl-jerry/mygorca/releases/latest/download/update-darwin-arm64.json"
	if got := githubReleasePrefix(feed); got != "https://github.com/zbl-jerry/mygorca/releases/" {
		t.Fatalf("unexpected github release prefix: %q", got)
	}
	tr := updateTransport{
		origin:            "https://github.com",
		githubReleaseBase: githubReleasePrefix(feed),
	}
	for _, allowed := range []string{
		"https://github.com/zbl-jerry/mygorca/releases/latest/download/update-darwin-arm64.json",
		"https://github.com/zbl-jerry/mygorca/releases/download/v0.1.2/mygorca-0.1.2.0-darwin-arm64.tar.gz",
		"https://release-assets.githubusercontent.com/github-production-release-asset/123?sig=abc",
		"https://objects.githubusercontent.com/github-production-release-asset-2e65be/456",
	} {
		req, _ := http.NewRequest(http.MethodGet, allowed, nil)
		if !tr.allowedURL(req.URL) {
			t.Errorf("expected allowed URL: %s", allowed)
		}
	}
	for _, blocked := range []string{
		"https://github.com/stablyai/orca/releases/latest/download/update-darwin-arm64.json",
		"https://github.com/zbl-jerry/mygorca/releases/../../../stablyai/orca/releases/latest/download/update-darwin-arm64.json",
		"https://github.com/other/repo/releases/download/v1/file.tar.gz",
		"https://evil.example/file.tar.gz",
		"http://release-assets.githubusercontent.com/file.tar.gz",
		"https://user@release-assets.githubusercontent.com/file.tar.gz",
	} {
		req, _ := http.NewRequest(http.MethodGet, blocked, nil)
		if tr.allowedURL(req.URL) {
			t.Errorf("expected blocked URL: %s", blocked)
		}
	}
	mixedFeed := "https://github.com/MyOrg/MyGorca/releases/latest/download/update-darwin-arm64.json"
	mixedTr := updateTransport{
		origin:            "https://github.com",
		githubReleaseBase: githubReleasePrefix(mixedFeed),
	}
	req, _ := http.NewRequest(http.MethodGet, "https://github.com/MyOrg/MyGorca/releases/download/v0.1.9/mygorca-0.1.9-darwin-arm64.tar.gz", nil)
	if !mixedTr.allowedURL(req.URL) {
		t.Errorf("expected mixed-case GitHub repo URL to be allowed")
	}
}
