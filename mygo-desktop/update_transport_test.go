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
