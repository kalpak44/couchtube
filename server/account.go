package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// account signs in with YouTube's own TV sign-in: the TV shows a code, the
// user approves it on a phone at google.com/device, and no password is typed on
// the TV. The token reads the user's feeds through YouTube's TV API.

const (
	tvClientID     = "861556708454-d6dlm3lh05idd8npek18k6be8ba3oc68.apps.googleusercontent.com"
	tvClientSecret = "SboVhoG9s0rNafixCSGGKXAT"
	tvScope        = "http://gdata.youtube.com https://www.googleapis.com/auth/youtube"
	deviceGrant    = "http://oauth.net/grant_type/device/1.0"

	// The TV client's InnerTube identity; yt-dlp's "tv" client tracks it.
	tvClientName    = "TVHTML5"
	tvClientVersion = "7.20260707.07.00"
	tvUserAgent     = "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/25.lts.30.1034943-gold (unlike Gecko), Unknown_TV_Unknown_0/Unknown (Unknown, Unknown)"
)

var errSignedOut = errors.New("not signed in")

type tokenState struct {
	Refresh string    `json:"refresh"`
	Access  string    `json:"access"`
	Expiry  time.Time `json:"expiry"`
	Name    string    `json:"name,omitempty"`
	Handle  string    `json:"handle,omitempty"`
	Avatar  string    `json:"avatar,omitempty"`
}

type devicePending struct {
	UserCode string    `json:"userCode"`
	URL      string    `json:"url"`
	Expires  time.Time `json:"expires"`
	Error    string    `json:"error,omitempty"`
}

type account struct {
	path   string
	client *http.Client

	mu      sync.Mutex
	tok     tokenState
	pending *devicePending
	attempt int
	watch   watchReporter
	// browser is the uploaded cookie session, used where the TV token falls short.
	browser func() (webSession, bool)

	subsCache []string
	subsAt    time.Time
}

func newAccount(dataDir string, client *http.Client) *account {
	a := &account{path: dataDir + "/account.json", client: client}
	a.watch.sessions = map[string]*watchSession{}
	if b, err := os.ReadFile(a.path); err == nil {
		_ = json.Unmarshal(b, &a.tok)
	}
	return a
}

// saveLocked keeps the token readable by the server alone.
func (a *account) saveLocked() {
	b, _ := json.Marshal(a.tok)
	tmp := a.path + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, a.path)
	}
}

func (a *account) oauth(endpoint string, form url.Values) (map[string]any, error) {
	resp, err := a.client.PostForm("https://oauth2.googleapis.com/"+endpoint, form)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

func str(m map[string]any, k string) string {
	s, _ := m[k].(string)
	return s
}

func num(m map[string]any, k string) float64 {
	f, _ := m[k].(float64)
	return f
}

// startSignIn asks for a code and polls in the background until it is
// approved, refused or expired.
func (a *account) startSignIn() (*devicePending, error) {
	out, err := a.oauth("device/code", url.Values{"client_id": {tvClientID}, "scope": {tvScope}})
	if err != nil {
		return nil, err
	}
	if str(out, "user_code") == "" {
		return nil, fmt.Errorf("sign-in refused: %s", first(str(out, "error_description"), str(out, "error")))
	}
	p := &devicePending{
		UserCode: str(out, "user_code"),
		URL:      first(str(out, "verification_url"), "https://www.google.com/device"),
		Expires:  time.Now().Add(time.Duration(num(out, "expires_in")) * time.Second),
	}
	interval := time.Duration(num(out, "interval")) * time.Second
	if interval < 5*time.Second {
		interval = 5 * time.Second
	}
	a.mu.Lock()
	a.pending = p
	a.attempt++
	attempt := a.attempt
	a.mu.Unlock()
	go a.pollSignIn(attempt, str(out, "device_code"), interval, p.Expires)
	return p, nil
}

func (a *account) pollSignIn(attempt int, deviceCode string, interval time.Duration, until time.Time) {
	for time.Now().Before(until) {
		time.Sleep(interval)
		a.mu.Lock()
		stale := a.attempt != attempt
		a.mu.Unlock()
		if stale {
			return
		}
		out, err := a.oauth("token", url.Values{
			"client_id": {tvClientID}, "client_secret": {tvClientSecret},
			"code": {deviceCode}, "grant_type": {deviceGrant},
		})
		if err != nil {
			continue
		}
		switch str(out, "error") {
		case "authorization_pending":
			continue
		case "slow_down":
			interval += 5 * time.Second
			continue
		case "":
			a.mu.Lock()
			a.tok = tokenState{
				Refresh: str(out, "refresh_token"),
				Access:  str(out, "access_token"),
				Expiry:  time.Now().Add(time.Duration(num(out, "expires_in")) * time.Second),
			}
			a.pending = nil
			a.saveLocked()
			a.mu.Unlock()
			a.loadProfile()
			return
		default:
			a.mu.Lock()
			if a.pending != nil {
				a.pending.Error = first(str(out, "error_description"), str(out, "error"))
			}
			a.mu.Unlock()
			return
		}
	}
}

// accessToken refreshes a minute before expiry.
func (a *account) accessToken() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.tok.Refresh == "" {
		return "", errSignedOut
	}
	if a.tok.Access != "" && time.Until(a.tok.Expiry) > time.Minute {
		return a.tok.Access, nil
	}
	out, err := a.oauth("token", url.Values{
		"client_id": {tvClientID}, "client_secret": {tvClientSecret},
		"refresh_token": {a.tok.Refresh}, "grant_type": {"refresh_token"},
	})
	if err != nil {
		return "", err
	}
	if str(out, "error") == "invalid_grant" {
		// Revoked from the Google account page; the TV has to sign in again.
		a.tok = tokenState{}
		a.saveLocked()
		return "", errSignedOut
	}
	if str(out, "access_token") == "" {
		return "", fmt.Errorf("token refresh failed: %s", str(out, "error"))
	}
	a.tok.Access = str(out, "access_token")
	a.tok.Expiry = time.Now().Add(time.Duration(num(out, "expires_in")) * time.Second)
	a.saveLocked()
	return a.tok.Access, nil
}

func (a *account) signOut() {
	a.mu.Lock()
	refresh := a.tok.Refresh
	a.tok = tokenState{}
	a.pending = nil
	a.subsCache = nil
	a.attempt++
	_ = os.Remove(a.path)
	a.mu.Unlock()
	if refresh != "" {
		_, _ = a.oauth("revoke", url.Values{"token": {refresh}})
	}
}

func (a *account) status() map[string]any {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := map[string]any{"signedIn": a.tok.Refresh != ""}
	if a.tok.Refresh != "" {
		out["name"], out["handle"], out["avatar"] = a.tok.Name, a.tok.Handle, a.tok.Avatar
	}
	if a.pending != nil && time.Now().Before(a.pending.Expires) {
		out["pending"] = a.pending
	}
	return out
}

func (a *account) signedIn() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.tok.Refresh != ""
}

// --- InnerTube -------------------------------------------------------------------------

// innertube calls the TV API as the signed-in user.
func (a *account) innertube(endpoint string, body map[string]any) (map[string]any, error) {
	token, err := a.accessToken()
	if err != nil {
		return nil, err
	}
	body["context"] = map[string]any{
		"client": map[string]any{
			"clientName": tvClientName, "clientVersion": tvClientVersion,
			"userAgent": tvUserAgent, "hl": "en", "gl": "US",
		},
	}
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, "https://www.youtube.com/youtubei/v1/"+endpoint+"?prettyPrint=false", bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", tvUserAgent)
	req.Header.Set("X-YouTube-Client-Name", "7")
	req.Header.Set("X-YouTube-Client-Version", tvClientVersion)
	resp, err := a.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("youtube answered %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	var out map[string]any
	err = json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(&out)
	return out, err
}

func (a *account) loadProfile() {
	out, err := a.innertube("account/accounts_list", map[string]any{})
	if err != nil {
		log.Printf("account: profile: %v", err)
		return
	}
	name, handle, avatar := accountProfile(out)
	a.mu.Lock()
	a.tok.Name, a.tok.Handle, a.tok.Avatar = name, handle, avatar
	a.saveLocked()
	a.mu.Unlock()
}
