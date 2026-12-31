package main

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// --- Reading the account's feeds -------------------------------------------------------

// accountFeed reads one browse page (FEhistory, FEsubscriptions, ...) or its
// continuation, as the signed-in user.
func (a *account) accountFeed(browseID, continuation string) ([]Item, string, error) {
	body := map[string]any{}
	if continuation != "" {
		body["continuation"] = continuation
	} else {
		body["browseId"] = browseID
	}
	out, err := a.innertube("browse", body)
	if err != nil {
		return nil, "", err
	}
	items := []Item{}
	collectVideos(out, &items, map[string]bool{})
	return items, findContinuation(out), nil
}

// collectVideos finds video entries in a response by the renderer shapes the
// TV and web clients use. Arrays keep YouTube's order; a map holds at most one
// renderer, so walking its keys in any order keeps the feed's order intact.
func collectVideos(v any, out *[]Item, seen map[string]bool) {
	switch t := v.(type) {
	case []any:
		for _, child := range t {
			collectVideos(child, out, seen)
		}
	case map[string]any:
		for key, child := range t {
			m, ok := child.(map[string]any)
			var it *Item
			if ok {
				switch key {
				case "tileRenderer":
					it = fromTile(m)
				case "videoRenderer", "gridVideoRenderer", "compactVideoRenderer", "playlistVideoRenderer":
					it = fromVideoRenderer(m)
				case "lockupViewModel":
					it = fromLockup(m)
				}
			}
			if it != nil {
				if !seen[it.ID] {
					seen[it.ID] = true
					*out = append(*out, *it)
				}
				continue
			}
			collectVideos(child, out, seen)
		}
	}
}

func fromTile(t map[string]any) *Item {
	ct, _ := t["contentType"].(string)
	id, _ := t["contentId"].(string)
	if !strings.Contains(ct, "VIDEO") || !videoIDRe.MatchString(id) {
		return nil
	}
	meta, _ := find(t["metadata"], "tileMetadataRenderer").(map[string]any)
	it := &Item{ID: id, Title: textOf(meta["title"])}
	if lines, ok := meta["lines"].([]any); ok && len(lines) > 0 {
		it.Channel = textOf(find(lines[0], "text"))
	}
	if ep, ok := find(t, "browseEndpoint").(map[string]any); ok {
		if bid, _ := ep["browseId"].(string); strings.HasPrefix(bid, "UC") {
			it.ChannelID = bid
		}
	}
	fillOverlays(it, t["header"])
	return it
}

func fromVideoRenderer(r map[string]any) *Item {
	id, _ := r["videoId"].(string)
	if !videoIDRe.MatchString(id) {
		return nil
	}
	it := &Item{ID: id, Title: textOf(r["title"])}
	for _, k := range []string{"shortBylineText", "ownerText", "longBylineText"} {
		if s := textOf(r[k]); s != "" {
			it.Channel = s
			if ep, ok := find(r[k], "browseEndpoint").(map[string]any); ok {
				it.ChannelID, _ = ep["browseId"].(string)
			}
			break
		}
	}
	it.Duration = parseClock(textOf(r["lengthText"]))
	fillOverlays(it, r["thumbnailOverlays"])
	return it
}

func fromLockup(l map[string]any) *Item {
	ct, _ := l["contentType"].(string)
	id, _ := l["contentId"].(string)
	if !strings.Contains(ct, "VIDEO") || !videoIDRe.MatchString(id) {
		return nil
	}
	it := &Item{ID: id}
	if meta, ok := find(l, "lockupMetadataViewModel").(map[string]any); ok {
		it.Title = textOf(meta["title"])
		if rows, ok := find(meta, "metadataRows").([]any); ok && len(rows) > 0 {
			it.Channel = textOf(find(rows[0], "text"))
		}
	}
	fillOverlays(it, l["contentImage"])
	return it
}

// fillOverlays reads the duration badge and the red "watched" bar.
func fillOverlays(it *Item, v any) {
	if ts, ok := find(v, "thumbnailOverlayTimeStatusRenderer").(map[string]any); ok && it.Duration == 0 {
		it.Duration = parseClock(textOf(ts["text"]))
		if style, _ := ts["style"].(string); style == "LIVE" {
			it.Live = true
		}
	}
	if rp, ok := find(v, "thumbnailOverlayResumePlaybackRenderer").(map[string]any); ok {
		if p, ok := rp["percentDurationWatched"].(float64); ok {
			it.Watched = p / 100
		}
	}
	if b, ok := find(v, "thumbnailBadgeViewModel").(map[string]any); ok && it.Duration == 0 {
		if s, _ := b["text"].(string); s != "" {
			it.Duration = parseClock(s)
		}
	}
	if p, ok := find(v, "startPercent").(float64); ok && it.Watched == 0 {
		it.Watched = p / 100
	}
}

func parseClock(s string) float64 {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0
	}
	total := 0
	for _, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil {
			return 0
		}
		total = total*60 + n
	}
	return float64(total)
}

func findContinuation(v any) string {
	for _, key := range []string{"nextContinuationData", "continuationCommand", "reloadContinuationData"} {
		if m, ok := find(v, key).(map[string]any); ok {
			for _, k := range []string{"continuation", "token"} {
				if s, _ := m[k].(string); s != "" {
					return s
				}
			}
		}
	}
	return ""
}

// ChannelEntry is one subscribed channel.
type ChannelEntry struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Avatar string `json:"avatar,omitempty"`
}

// accountChannels reads the subscribed-channels page or its continuation.
func (a *account) accountChannels(continuation string) ([]ChannelEntry, string, error) {
	body := map[string]any{}
	if continuation != "" {
		body["continuation"] = continuation
	} else {
		body["browseId"] = "FEchannels"
	}
	out, err := a.innertube("browse", body)
	if err != nil {
		return nil, "", err
	}
	chans := []ChannelEntry{}
	collectChannels(out, &chans, map[string]bool{})
	return chans, findContinuation(out), nil
}

func collectChannels(v any, out *[]ChannelEntry, seen map[string]bool) {
	switch t := v.(type) {
	case []any:
		for _, child := range t {
			collectChannels(child, out, seen)
		}
	case map[string]any:
		for key, child := range t {
			m, ok := child.(map[string]any)
			var c *ChannelEntry
			if ok {
				switch key {
				case "channelRenderer", "gridChannelRenderer":
					id, _ := m["channelId"].(string)
					c = &ChannelEntry{ID: id, Name: textOf(m["title"]), Avatar: lastThumb(m["thumbnail"])}
				case "tileRenderer", "lockupViewModel":
					ct, _ := m["contentType"].(string)
					id, _ := m["contentId"].(string)
					if strings.Contains(ct, "CHANNEL") {
						c = &ChannelEntry{ID: id, Name: textOf(find(m, "title")), Avatar: firstImage(m)}
					}
				}
			}
			if c != nil && strings.HasPrefix(c.ID, "UC") {
				if !seen[c.ID] {
					seen[c.ID] = true
					*out = append(*out, *c)
				}
				continue
			}
			collectChannels(child, out, seen)
		}
	}
}

// firstImage finds an avatar in either the thumbnails or the image-sources shape.
func firstImage(v any) string {
	if u := lastThumb(find(v, "thumbnail")); u != "" {
		return u
	}
	if srcs, ok := find(v, "sources").([]any); ok && len(srcs) > 0 {
		if m, ok := srcs[len(srcs)-1].(map[string]any); ok {
			u, _ := m["url"].(string)
			if len(u) > 2 && u[:2] == "//" {
				u = "https:" + u
			}
			return u
		}
	}
	return ""
}

// subscribedIDs is every channel the account follows, read once and cached,
// so pages can show a correct Subscribe button without asking per channel.
func (a *account) subscribedIDs() ([]string, error) {
	a.mu.Lock()
	if a.subsCache != nil && time.Since(a.subsAt) < 10*time.Minute {
		ids := a.subsCache
		a.mu.Unlock()
		return ids, nil
	}
	a.mu.Unlock()
	ids := []string{}
	next := ""
	for page := 0; page < 30; page++ {
		chans, cont, err := a.accountChannels(next)
		if err != nil {
			return nil, err
		}
		for _, c := range chans {
			ids = append(ids, c.ID)
		}
		if cont == "" || cont == next {
			break
		}
		next = cont
	}
	a.mu.Lock()
	a.subsCache, a.subsAt = ids, time.Now()
	a.mu.Unlock()
	return ids, nil
}

// setSubscribed subscribes or unsubscribes the account on YouTube itself.
func (a *account) setSubscribed(id string, on bool) error {
	endpoint := "subscription/unsubscribe"
	if on {
		endpoint = "subscription/subscribe"
	}
	if _, err := a.innertube(endpoint, map[string]any{"channelIds": []string{id}}); err != nil {
		return err
	}
	a.mu.Lock()
	a.subsCache = nil
	a.mu.Unlock()
	return nil
}

// --- Writing watch history back ---------------------------------------------------------

// watchSession reports one playback to YouTube the way TV clients do, so it
// lands in the account's history with its resume point.
type watchSession struct {
	cpn       string
	playback  string
	watchtime string
	lastPos   float64
	started   bool
	created   time.Time
	// web marks tracking URLs issued to the browser session, which only that
	// session's cookies can ping.
	web bool
}

type watchReporter struct {
	mu       sync.Mutex
	sessions map[string]*watchSession
}

func randomCPN() string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(b)
}

func (a *account) session(id string) (*watchSession, error) {
	a.watch.mu.Lock()
	if s, ok := a.watch.sessions[id]; ok && time.Since(s.created) < 4*time.Hour {
		a.watch.mu.Unlock()
		return s, nil
	}
	a.watch.mu.Unlock()
	out, err := a.innertube("player", map[string]any{"videoId": id})
	if err != nil {
		return nil, err
	}
	web := false
	if trackingURL(out, "videostatsPlaybackUrl") == "" && a.browser != nil {
		if ws, ok := a.browser(); ok {
			if wout, werr := a.webPlayer(ws, id); werr == nil {
				out, web = wout, true
			}
		}
	}
	s := &watchSession{
		cpn:       randomCPN(),
		playback:  trackingURL(out, "videostatsPlaybackUrl"),
		watchtime: trackingURL(out, "videostatsWatchtimeUrl"),
		created:   time.Now(),
		web:       web,
	}
	if s.playback == "" {
		status, _ := out["playabilityStatus"].(map[string]any)
		return nil, fmt.Errorf("no playback tracking for %s: %s %s", id, str(status, "status"), str(status, "reason"))
	}
	a.watch.mu.Lock()
	a.watch.sessions[id] = s
	a.watch.mu.Unlock()
	return s, nil
}

func trackingURL(player map[string]any, key string) string {
	pt, _ := player["playbackTracking"].(map[string]any)
	m, _ := pt[key].(map[string]any)
	s, _ := m["baseUrl"].(string)
	return s
}

func (a *account) ping(s *watchSession, base string, params url.Values) error {
	u, err := url.Parse(base)
	if err != nil {
		return err
	}
	q := u.Query()
	for k, v := range params {
		q[k] = v
	}
	u.RawQuery = q.Encode()
	req, _ := http.NewRequest(http.MethodGet, u.String(), nil)
	if s.web {
		ws, ok := a.browser()
		if !ok {
			return errors.New("playback cookies were removed")
		}
		ws.sign(req)
	} else {
		token, err := a.accessToken()
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("User-Agent", tvUserAgent)
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("tracking answered %d", resp.StatusCode)
	}
	return nil
}

// reportWatch marks the video watched on first call, then records how far it
// got, which is what YouTube's red progress bar shows.
func (a *account) reportWatch(id string, pos, dur float64) error {
	s, err := a.session(id)
	if err != nil {
		return err
	}
	f := func(x float64) string { return strconv.FormatFloat(x, 'f', 3, 64) }
	common := url.Values{"ver": {"2"}, "cpn": {s.cpn}, "cmt": {f(pos)}, "len": {f(dur)}}
	a.watch.mu.Lock()
	first := !s.started
	s.started = true
	last := s.lastPos
	s.lastPos = pos
	a.watch.mu.Unlock()
	if first {
		if err := a.ping(s, s.playback, common); err != nil {
			return err
		}
	}
	if s.watchtime == "" || pos <= 0 {
		return nil
	}
	wt := url.Values{"st": {f(last)}, "et": {f(pos)}, "state": {"playing"}}
	for k, v := range common {
		wt[k] = v
	}
	return a.ping(s, s.watchtime, wt)
}
