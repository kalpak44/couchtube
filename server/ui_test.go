package main

import (
	"net/http/httptest"
	"testing"
)

func TestChooseUIByDevice(t *testing.T) {
	cases := map[string]string{
		"Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36 WebAppManager": "tv",
		"Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36":      "tv",
		"Mozilla/5.0 (Linux; Android 11; AFTKA Build/RS8121.3373N; wv) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36":     "tv",
		"Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2 Build/STT1.211025.001.Z4) AppleWebKit/537.36 Chrome/120.0 Safari/537.36":  "tv",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1":    "web",
		"Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1":             "web",
		"Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36":      "web",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36":      "web",
	}
	for ua, want := range cases {
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("User-Agent", ua)
		if got := chooseUI(httptest.NewRecorder(), r); got != want {
			t.Errorf("%s: got %s, want %s", ua, got, want)
		}
	}
	r := httptest.NewRequest("GET", "/?ui=tv", nil)
	r.Header.Set("User-Agent", "Mozilla/5.0 (iPhone)")
	w := httptest.NewRecorder()
	if chooseUI(w, r) != "tv" || w.Result().Cookies()[0].Value != "tv" {
		t.Error("?ui=tv did not override and remember")
	}
}
