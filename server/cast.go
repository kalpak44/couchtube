package main

import (
	"bufio"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// cast makes the server a YouTube "screen": the YouTube app links to it with a
// TV code, and its commands reach the TV page through an event stream. The
// protocol is YouTube's private Lounge API, the one smart TVs speak.

const (
	loungeBase = "https://www.youtube.com/api/lounge"
	castApp    = "couchtube"
)

// errScreenRefused means YouTube no longer accepts the screen's secret. A new
// screen means linking the phone again, so it is replaced only then.
var errScreenRefused = errors.New("YouTube refused the screen")

type castIdentity struct {
	ScreenID     string    `json:"screenId"`
	ScreenSecret string    `json:"screenSecret"`
	DeviceID     string    `json:"deviceId"`
	LoungeToken  string    `json:"loungeToken"`
	TokenExpires time.Time `json:"tokenExpires"`
}

// castCommand is what the TV page receives.
type castCommand struct {
	Type    string            `json:"type"`
	Params  map[string]string `json:"params,omitempty"`
	Remotes []string          `json:"remotes,omitempty"`
}

// castState is what the TV page reports back, mirrored to the phone.
type castState struct {
	VideoID     string  `json:"videoId"`
	ListID      string  `json:"listId"`
	CurrentTime float64 `json:"currentTime"`
	Duration    float64 `json:"duration"`
	State       int     `json:"state"` // -1 idle, 0 ended, 1 playing, 2 paused, 3 buffering
	Volume      int     `json:"volume"`
	Muted       bool    `json:"muted"`
}

type caster struct {
	name   string
	path   string
	client *http.Client

	mu       sync.Mutex
	id       castIdentity
	code     string
	codeAt   time.Time
	sid      string
	gsession string
	aid      int
	rid      int
	ofs      int
	remotes  map[string]string
	queue    castQueue
	state    castState
	subs     map[chan castCommand]struct{}
	online   bool
}

type castQueue struct {
	ListID  string   `json:"listId"`
	VideoID string   `json:"videoId"`
	Index   int      `json:"index"`
	IDs     []string `json:"ids"`
}

func newCaster(name, dataDir string, client *http.Client) *caster {
	c := &caster{
		name:    name,
		path:    dataDir + "/cast.json",
		client:  client,
		remotes: map[string]string{},
		subs:    map[chan castCommand]struct{}{},
		state:   castState{State: -1, Volume: 100},
	}
	if b, err := os.ReadFile(c.path); err == nil {
		_ = json.Unmarshal(b, &c.id)
	}
	return c
}

func (c *caster) save() {
	b, _ := json.Marshal(c.id)
	tmp := c.path + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, c.path)
	}
}

func randomDigits(n int) string {
	var b strings.Builder
	for i := 0; i < n; i++ {
		d, _ := rand.Int(rand.Reader, big.NewInt(10))
		b.WriteByte(byte('0' + d.Int64()))
	}
	return b.String()
}

func randomID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// --- Pairing ---------------------------------------------------------------------------

func (c *caster) secretParams(v url.Values) url.Values {
	v.Set("screenIdSecret", c.id.ScreenSecret)
	v.Set("enforce_screen_id_secret_validation", "true")
	return v
}

func (c *caster) postForm(path string, form url.Values) ([]byte, error) {
	resp, err := c.client.PostForm(loungeBase+path, form)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusUnauthorized {
		return nil, errScreenRefused
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered %d", path, resp.StatusCode)
	}
	return body, err
}

// ensureScreen registers a screen with a secret, which YouTube requires of a
// bind since December 2026, and refreshes the lounge token before it lapses.
func (c *caster) ensureScreen() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.id.ScreenID == "" || c.id.ScreenSecret == "" {
		resp, err := c.client.Get(loungeBase + "/pairing/generate_screen_id?enable_screen_id_secret_generation=true")
		if err != nil {
			return err
		}
		var out struct {
			ScreenID     string `json:"screenId"`
			ScreenSecret string `json:"screenIdSecret"`
		}
		err = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		if err != nil || out.ScreenID == "" || out.ScreenSecret == "" {
			return fmt.Errorf("could not register a screen: %v", err)
		}
		if c.id.DeviceID == "" {
			c.id.DeviceID = randomID()
		}
		c.id.ScreenID, c.id.ScreenSecret = out.ScreenID, out.ScreenSecret
		c.id.LoungeToken = ""
		c.code = ""
	}
	if c.id.LoungeToken == "" || time.Until(c.id.TokenExpires) < 24*time.Hour {
		body, err := c.postForm("/pairing/get_lounge_token_batch", c.secretParams(url.Values{"screen_ids": {c.id.ScreenID}}))
		if err != nil {
			return err
		}
		var out struct {
			Screens []struct {
				LoungeToken string `json:"loungeToken"`
				Expiration  int64  `json:"expiration"`
			} `json:"screens"`
		}
		if err := json.Unmarshal(body, &out); err != nil || len(out.Screens) == 0 {
			return errors.New("no lounge token")
		}
		c.id.LoungeToken = out.Screens[0].LoungeToken
		c.id.TokenExpires = time.UnixMilli(out.Screens[0].Expiration)
	}
	c.save()
	return nil
}

// pairingCode registers a fresh TV code; YouTube keeps one valid for minutes.
func (c *caster) pairingCode() (string, error) {
	if err := c.ensureScreen(); err != nil {
		return "", err
	}
	c.mu.Lock()
	if c.code != "" && time.Since(c.codeAt) < 4*time.Minute {
		code := c.code
		c.mu.Unlock()
		return code, nil
	}
	code := randomDigits(12)
	form := c.secretParams(url.Values{
		"access_type":  {"permanent"},
		"app":          {castApp},
		"pairing_code": {code},
		"screen_id":    {c.id.ScreenID},
		"screen_name":  {c.name},
		"device_id":    {c.id.DeviceID},
	})
	c.mu.Unlock()
	if _, err := c.postForm("/pairing/register_pairing_code", form); err != nil {
		return "", err
	}
	c.mu.Lock()
	c.code, c.codeAt = code, time.Now()
	c.mu.Unlock()
	return code, nil
}

// --- Session ---------------------------------------------------------------------------

func (c *caster) bindURL(extra url.Values) string {
	v := url.Values{
		"device":        {"LOUNGE_SCREEN"},
		"theme":         {"cl"},
		"capabilities":  {"dsp,mic,dpa"},
		"mdxVersion":    {"2"},
		"VER":           {"8"},
		"v":             {"2"},
		"t":             {"1"},
		"app":           {castApp},
		"name":          {c.name},
		"id":            {c.id.DeviceID},
		"loungeIdToken": {c.id.LoungeToken},
		"CVER":          {"1"},
		"zx":            {randomDigits(12)},
	}
	c.secretParams(v)
	for k, vals := range extra {
		v[k] = vals
	}
	return loungeBase + "/bc/bind?" + v.Encode()
}

// run keeps one session open for the life of the server, reconnecting with
// backoff; YouTube ends a long poll every few minutes by design.
func (c *caster) run() {
	backoff := 2 * time.Second
	for {
		err := c.session()
		c.setOnline(false)
		if errors.Is(err, errScreenRefused) {
			c.mu.Lock()
			c.id.ScreenSecret = ""
			c.mu.Unlock()
		}
		if err != nil {
			log.Printf("cast: %v", err)
		}
		time.Sleep(backoff)
		if backoff < 2*time.Minute {
			backoff *= 2
		}
		if err == nil {
			backoff = 2 * time.Second
		}
	}
}

func (c *caster) setOnline(on bool) {
	c.mu.Lock()
	c.online = on
	c.mu.Unlock()
}

func (c *caster) session() error {
	if err := c.ensureScreen(); err != nil {
		return err
	}
	c.mu.Lock()
	c.sid, c.gsession, c.aid, c.ofs = "", "", 0, 0
	c.rid = 1000 + int(time.Now().UnixNano()%9000)
	u := c.bindURL(url.Values{"RID": {strconv.Itoa(c.rid)}, "AID": {"0"}})
	c.mu.Unlock()

	resp, err := c.client.PostForm(u, url.Values{"count": {"0"}})
	if err != nil {
		return err
	}
	err = c.readChunks(resp)
	if err != nil {
		return err
	}
	c.mu.Lock()
	ok := c.sid != ""
	c.mu.Unlock()
	if !ok {
		return errors.New("bind returned no session")
	}
	c.setOnline(true)
	for {
		c.mu.Lock()
		poll := c.bindURL(url.Values{
			"RID": {"rpc"}, "SID": {c.sid}, "gsessionid": {c.gsession},
			"AID": {strconv.Itoa(c.aid)}, "CI": {"0"}, "TYPE": {"xmlhttp"},
		})
		c.mu.Unlock()
		resp, err := c.client.Get(poll)
		if err != nil {
			return err
		}
		if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
			resp.Body.Close()
			// The session expired; the next bind starts a new one.
			return nil
		}
		if err := c.readChunks(resp); err != nil {
			return err
		}
	}
}

// readChunks reads the length-prefixed arrays the bind endpoint streams.
func (c *caster) readChunks(resp *http.Response) error {
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusUnauthorized {
		return errScreenRefused
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("bind answered %d", resp.StatusCode)
	}
	r := bufio.NewReader(resp.Body)
	for {
		line, err := r.ReadString('\n')
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		n, convErr := strconv.Atoi(strings.TrimSpace(line))
		if convErr != nil {
			continue
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(r, buf); err != nil {
			return err
		}
		var events [][]json.RawMessage
		if json.Unmarshal(buf, &events) != nil {
			continue
		}
		for _, ev := range events {
			c.handleEvent(ev)
		}
	}
}

func (c *caster) handleEvent(ev []json.RawMessage) {
	if len(ev) < 2 {
		return
	}
	var aid int
	_ = json.Unmarshal(ev[0], &aid)
	var body []json.RawMessage
	if json.Unmarshal(ev[1], &body) != nil || len(body) == 0 {
		return
	}
	var name string
	_ = json.Unmarshal(body[0], &name)
	params := map[string]string{}
	if len(body) > 1 {
		var raw map[string]any
		if json.Unmarshal(body[1], &raw) == nil {
			for k, v := range raw {
				params[k] = fmt.Sprint(v)
			}
		}
	}

	c.mu.Lock()
	if aid > c.aid {
		c.aid = aid
	}
	switch name {
	case "c":
		var sid string
		_ = json.Unmarshal(body[1], &sid)
		c.sid = sid
	case "S":
		var gs string
		_ = json.Unmarshal(body[1], &gs)
		c.gsession = gs
	}
	c.mu.Unlock()

	switch name {
	case "c", "S", "noop", "loungeStatus":
	default:
		log.Printf("cast: %s %v", name, params)
	}

	switch name {
	case "remoteConnected":
		c.mu.Lock()
		c.remotes[params["id"]] = params["name"]
		c.mu.Unlock()
		c.broadcast(castCommand{Type: "connected", Params: map[string]string{"name": params["name"]}})
		c.sendNowPlaying()
	case "remoteDisconnected":
		c.mu.Lock()
		delete(c.remotes, params["id"])
		c.mu.Unlock()
		c.broadcast(castCommand{Type: "disconnected", Params: map[string]string{"name": params["name"]}})
	case "getNowPlaying":
		c.sendNowPlaying()
	case "getVolume":
		c.sendVolume()
	case "setPlaylist", "updatePlaylist":
		c.setQueue(params)
		if name == "setPlaylist" {
			c.broadcast(castCommand{Type: "play", Params: params})
		}
		c.sendNowPlaying()
	case "next", "previous":
		if id := c.step(name); id != "" {
			c.broadcast(castCommand{Type: "play", Params: map[string]string{"videoId": id, "currentTime": "0"}})
		}
	case "play", "pause", "seekTo", "setVolume", "stopVideo",
		"setSubtitlesTrack", "setAutoplayMode", "dpadCommand":
		c.broadcast(castCommand{Type: name, Params: params})
	}
}

func (c *caster) setQueue(p map[string]string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.queue.ListID = p["listId"]
	if p["videoId"] != "" {
		c.queue.VideoID = p["videoId"]
	}
	if ids := p["videoIds"]; ids != "" {
		c.queue.IDs = strings.Split(ids, ",")
	}
	if i, err := strconv.Atoi(p["currentIndex"]); err == nil {
		c.queue.Index = i
	}
}

// step moves through the phone's queue; the TV page only knows the video.
func (c *caster) step(dir string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	i := c.queue.Index + 1
	if dir == "previous" {
		i = c.queue.Index - 1
	}
	if i < 0 || i >= len(c.queue.IDs) {
		return ""
	}
	c.queue.Index = i
	c.queue.VideoID = c.queue.IDs[i]
	return c.queue.VideoID
}

// send posts one message to the session, the way a TV reports its player.
func (c *caster) send(sc string, params map[string]string) {
	c.mu.Lock()
	if c.sid == "" {
		c.mu.Unlock()
		return
	}
	c.rid++
	form := url.Values{"count": {"1"}, "ofs": {strconv.Itoa(c.ofs)}, "req0__sc": {sc}}
	for k, v := range params {
		form.Set("req0_"+k, v)
	}
	c.ofs++
	u := c.bindURL(url.Values{
		"RID": {strconv.Itoa(c.rid)}, "SID": {c.sid}, "gsessionid": {c.gsession},
		"AID": {strconv.Itoa(c.aid)},
	})
	c.mu.Unlock()
	resp, err := c.client.PostForm(u, form)
	if err != nil {
		log.Printf("cast: send %s: %v", sc, err)
		return
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
}

func (c *caster) sendNowPlaying() {
	c.mu.Lock()
	st, q := c.state, c.queue
	c.mu.Unlock()
	if st.VideoID == "" {
		c.send("nowPlaying", map[string]string{})
		return
	}
	c.send("nowPlaying", map[string]string{
		"videoId":           st.VideoID,
		"currentTime":       strconv.FormatFloat(st.CurrentTime, 'f', 3, 64),
		"duration":          strconv.FormatFloat(st.Duration, 'f', 3, 64),
		"state":             strconv.Itoa(st.State),
		"listId":            q.ListID,
		"currentIndex":      strconv.Itoa(q.Index),
		"loadedTime":        "0",
		"seekableStartTime": "0",
		"seekableEndTime":   strconv.FormatFloat(st.Duration, 'f', 3, 64),
	})
}

func (c *caster) sendVolume() {
	c.mu.Lock()
	st := c.state
	c.mu.Unlock()
	c.send("onVolumeChanged", map[string]string{"volume": strconv.Itoa(st.Volume), "muted": strconv.FormatBool(st.Muted)})
}

// report takes the TV page's player state and mirrors it to the phone.
func (c *caster) report(s castState) {
	c.mu.Lock()
	prev := c.state
	c.state = s
	if s.VideoID != "" && s.VideoID != c.queue.VideoID {
		c.queue.VideoID = s.VideoID
		for i, id := range c.queue.IDs {
			if id == s.VideoID {
				c.queue.Index = i
			}
		}
	}
	connected := len(c.remotes) > 0
	c.mu.Unlock()
	if !connected {
		return
	}
	if s.VideoID != prev.VideoID {
		c.sendNowPlaying()
	}
	if s.State != prev.State || s.VideoID != prev.VideoID || abs(s.CurrentTime-prev.CurrentTime) > 3 {
		c.send("onStateChange", map[string]string{
			"currentTime":       strconv.FormatFloat(s.CurrentTime, 'f', 3, 64),
			"duration":          strconv.FormatFloat(s.Duration, 'f', 3, 64),
			"state":             strconv.Itoa(s.State),
			"cpn":               "couchtube",
			"loadedTime":        "0",
			"seekableStartTime": "0",
			"seekableEndTime":   strconv.FormatFloat(s.Duration, 'f', 3, 64),
		})
	}
	if s.Volume != prev.Volume || s.Muted != prev.Muted {
		c.sendVolume()
	}
}

func abs(f float64) float64 {
	if f < 0 {
		return -f
	}
	return f
}

// --- Event stream to the TV page -------------------------------------------------------

func (c *caster) subscribe() chan castCommand {
	ch := make(chan castCommand, 16)
	c.mu.Lock()
	c.subs[ch] = struct{}{}
	c.mu.Unlock()
	return ch
}

func (c *caster) unsubscribe(ch chan castCommand) {
	c.mu.Lock()
	delete(c.subs, ch)
	c.mu.Unlock()
}

func (c *caster) broadcast(cmd castCommand) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for ch := range c.subs {
		select {
		case ch <- cmd:
		default:
			// A stalled TV page must not block the session.
		}
	}
}

func (c *caster) status() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	names := make([]string, 0, len(c.remotes))
	for _, n := range c.remotes {
		names = append(names, n)
	}
	return map[string]any{"online": c.online, "name": c.name, "remotes": names}
}

func (s *server) handleCastEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		httpError(w, http.StatusInternalServerError, errors.New("streaming unsupported"))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	ch := s.cast.subscribe()
	defer s.cast.unsubscribe(ch)
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	_, _ = fmt.Fprint(w, ": connected\n\n")
	flusher.Flush()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ping.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case cmd := <-ch:
			b, _ := json.Marshal(cmd)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			flusher.Flush()
		}
	}
}

func (s *server) handleCastState(w http.ResponseWriter, r *http.Request) {
	var st castState
	if err := readJSON(r, &st); err != nil {
		httpError(w, http.StatusBadRequest, err)
		return
	}
	go s.cast.report(st)
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleCastCode(w http.ResponseWriter, r *http.Request) {
	code, err := s.cast.pairingCode()
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	pretty := code[0:3] + " " + code[3:6] + " " + code[6:9] + " " + code[9:12]
	out := s.cast.status()
	out["code"] = pretty
	writeJSON(w, out)
}
