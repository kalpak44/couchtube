package main

import (
	"bufio"
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// The web client yt-dlp also uses; the TV sign-in's own player call no longer
// returns playback tracking, while a cookie-signed web call still does.
const (
	webClientVersion = "2.20260708.00.00"
	webUserAgent     = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.5 Safari/605.1.15"
	webOrigin        = "https://www.youtube.com"
)

// webSession is the uploaded browser session as request headers.
type webSession struct {
	cookie string
	sids   [3]string // SAPISID, __Secure-1PAPISID, __Secure-3PAPISID
}

// webSession reads youtube.com's unexpired cookies; ok is false without any.
func (y *ytdlp) webSession() (webSession, bool) {
	y.cookiesMu.Lock()
	b, err := os.ReadFile(y.cookies)
	y.cookiesMu.Unlock()
	if err != nil {
		return webSession{}, false
	}
	var ws webSession
	var parts []string
	now := time.Now().Unix()
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		f := strings.Split(strings.TrimPrefix(sc.Text(), "#HttpOnly_"), "\t")
		if len(f) != 7 || !strings.HasSuffix(f[0], "youtube.com") {
			continue
		}
		if exp, _ := strconv.ParseInt(f[4], 10, 64); exp > 0 && exp < now {
			continue
		}
		parts = append(parts, f[5]+"="+f[6])
		switch f[5] {
		case "SAPISID":
			ws.sids[0] = f[6]
		case "__Secure-1PAPISID":
			ws.sids[1] = f[6]
		case "__Secure-3PAPISID":
			ws.sids[2] = f[6]
		}
	}
	if ws.sids[0] == "" {
		// YouTube itself falls back to the 3P cookie when SAPISID is absent.
		ws.sids[0] = ws.sids[2]
	}
	ws.cookie = strings.Join(parts, "; ")
	return ws, ws.sids[0] != ""
}

// authorization is the SAPISIDHASH header a signed-in youtube.com page sends.
func (ws webSession) authorization() string {
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	var out []string
	for i, scheme := range []string{"SAPISIDHASH", "SAPISID1PHASH", "SAPISID3PHASH"} {
		if ws.sids[i] == "" {
			continue
		}
		sum := sha1.Sum([]byte(ts + " " + ws.sids[i] + " " + webOrigin))
		out = append(out, scheme+" "+ts+"_"+hex.EncodeToString(sum[:]))
	}
	return strings.Join(out, " ")
}

func (ws webSession) sign(req *http.Request) {
	req.Header.Set("Cookie", ws.cookie)
	req.Header.Set("Authorization", ws.authorization())
	req.Header.Set("X-Origin", webOrigin)
	req.Header.Set("Origin", webOrigin)
	req.Header.Set("X-Goog-AuthUser", "0")
	req.Header.Set("User-Agent", webUserAgent)
}

// webPlayer asks for a video's player response as the browser session.
func (a *account) webPlayer(ws webSession, id string) (map[string]any, error) {
	body, _ := json.Marshal(map[string]any{
		"videoId": id,
		"context": map[string]any{"client": map[string]any{
			"clientName": "WEB", "clientVersion": webClientVersion, "hl": "en", "gl": "US",
		}},
	})
	req, _ := http.NewRequest(http.MethodPost, webOrigin+"/youtubei/v1/player?prettyPrint=false", bytes.NewReader(body))
	ws.sign(req)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-YouTube-Client-Name", "1")
	req.Header.Set("X-YouTube-Client-Version", webClientVersion)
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
