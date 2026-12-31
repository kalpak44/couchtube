package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCookiesRoundTrip(t *testing.T) {
	dir := t.TempDir()
	y := newYTDLP("yt-dlp", dir, filepath.Join(dir, "cookies.txt"), 1)
	if err := y.setCookies([]byte("not cookies")); err == nil {
		t.Fatal("accepted a file without youtube.com cookies")
	}
	if err := y.setCookies([]byte("# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tv1\n")); err != nil {
		t.Fatal(err)
	}
	if !y.hasCookies() {
		t.Fatal("cookies not saved")
	}

	// A rotated session from a successful run replaces the stored one.
	start := time.Now().Add(time.Second)
	jar := y.cookieCopy()
	rotated := ".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tv2\n"
	_ = os.WriteFile(jar, []byte(rotated), 0o600)
	y.keepCookies(jar, true, start)
	if b, _ := os.ReadFile(y.cookies); string(b) != rotated {
		t.Fatalf("rotated session not kept: %q", b)
	}

	// A session YouTube signed out does not replace the stored one.
	jar = y.cookieCopy()
	_ = os.WriteFile(jar, []byte(".youtube.com\tTRUE\t/\tTRUE\t0\tSID\tv3\n"), 0o600)
	y.keepCookies(jar, true, start)
	if !y.cookiesSignedIn() {
		t.Fatal("signed-out session saved over the signed-in one")
	}

	// Cookies removed during a run are not brought back by it.
	jar = y.cookieCopy()
	y.clearCookies()
	y.keepCookies(jar, true, start)
	if y.hasCookies() {
		t.Fatal("removed cookies came back")
	}
	if _, err := os.Stat(jar); !os.IsNotExist(err) {
		t.Fatal("run copy left behind")
	}
}
