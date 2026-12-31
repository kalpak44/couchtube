package main

import (
	"net/http/httptest"
	"testing"
)

// Building the router panics on conflicting patterns, which no compile step sees.
func TestRoutesRegister(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir + "/state.json")
	if err != nil {
		t.Fatal(err)
	}
	s := newServer(config{dataDir: dir}, st, newYTDLP("yt-dlp", dir, dir+"/cookies.txt", 1))
	rec := httptest.NewRecorder()
	s.handler().ServeHTTP(rec, httptest.NewRequest("GET", "/api/audio/bad/flac", nil))
	if rec.Code != 400 {
		t.Fatalf("bad codec answered %d", rec.Code)
	}
}
