package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The TV path asks YouTube's TV player API for a video as the signed-in account,
// the way SmartTube does. That request passes the bot check yt-dlp's anonymous
// clients fail from this address, and needs no cookies.
//
// Only videos whose stream URLs come unscrambled play this way: a scrambled one
// needs a TV PO token, which BotGuard issues only to a page on youtube.com's own
// origin. Those, and every failure here, fall back to yt-dlp.

const (
	// The older TV client is the one YouTube answers without a PO token; a newer
	// version answers "The page needs to be reloaded".
	tvPlayVersion   = "5.20260901"
	tvPlayUserAgent = "Mozilla/5.0 (DirectFB; Linux x86_64) Cobalt/4.13031-qa (unlike Gecko) Starboard/1"
)

var errScrambled = errors.New("scrambled stream URLs")

// --- Player script -----------------------------------------------------------------------

// tvScript is YouTube's TV player script: its signatureTimestamp goes in every
// player request, and its throttling function solves the n parameter.
type tvScript struct {
	id  string
	js  string
	sts int
}

type tvScripts struct {
	client *http.Client

	mu      sync.Mutex
	cur     *tvScript
	checked time.Time
}

var (
	playerIDRe = regexp.MustCompile(`player\\?/([0-9a-f]{8})\\?/`)
	stsRe      = regexp.MustCompile(`(?:signatureTimestamp|sts)\s*:\s*(\d{5})`)
)

// get checks for a new player at most hourly, which is how often YouTube ships one.
func (t *tvScripts) get() (*tvScript, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.cur != nil && time.Since(t.checked) < time.Hour {
		return t.cur, nil
	}
	api, err := t.fetch("https://www.youtube.com/iframe_api")
	if err != nil {
		return t.stale(err)
	}
	m := playerIDRe.FindStringSubmatch(api)
	if m == nil {
		return t.stale(errors.New("no player id in iframe_api"))
	}
	if t.cur != nil && t.cur.id == m[1] {
		t.checked = time.Now()
		return t.cur, nil
	}
	js, err := t.fetch("https://www.youtube.com/s/player/" + m[1] + "/tv-player-ias.vflset/tv-player-ias.js")
	if err != nil {
		return t.stale(err)
	}
	sm := stsRe.FindStringSubmatch(js)
	if sm == nil {
		return t.stale(errors.New("no signatureTimestamp in the player"))
	}
	sts, _ := strconv.Atoi(sm[1])
	t.cur, t.checked = &tvScript{id: m[1], js: js, sts: sts}, time.Now()
	return t.cur, nil
}

// stale keeps serving the player already loaded when a refresh fails.
func (t *tvScripts) stale(err error) (*tvScript, error) {
	if t.cur != nil {
		return t.cur, nil
	}
	return nil, err
}

func (t *tvScripts) fetch(u string) (string, error) {
	req, _ := http.NewRequest(http.MethodGet, u, nil)
	req.Header.Set("User-Agent", tvPlayUserAgent)
	resp, err := t.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s answered %d", u, resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	return string(b), err
}

// --- Throttling solver -------------------------------------------------------------------

// nSolver runs yt-dlp's own challenge solver in deno. Its scripts are read from
// the yt-dlp binary, a zip, so they move with yt-dlp's daily update.
type nSolver struct {
	ytdlp string

	mu      sync.Mutex
	lib     string
	core    string
	loaded  time.Time
	answers map[string]string
}

func newNSolver(ytdlp string) *nSolver {
	return &nSolver{ytdlp: ytdlp, answers: map[string]string{}}
}

func (n *nSolver) scripts() (string, string, error) {
	st, err := os.Stat(n.ytdlp)
	if err != nil {
		return "", "", err
	}
	if n.lib != "" && !st.ModTime().After(n.loaded) {
		return n.lib, n.core, nil
	}
	z, err := zip.OpenReader(n.ytdlp)
	if err != nil {
		return "", "", fmt.Errorf("reading yt-dlp: %w", err)
	}
	defer z.Close()
	read := func(name string) (string, error) {
		f, err := z.Open(name)
		if err != nil {
			return "", err
		}
		defer f.Close()
		b, err := io.ReadAll(f)
		return string(b), err
	}
	lib, err := read("yt_dlp_ejs/yt/solver/lib.min.js")
	if err != nil {
		return "", "", err
	}
	core, err := read("yt_dlp_ejs/yt/solver/core.min.js")
	if err != nil {
		return "", "", err
	}
	n.lib, n.core, n.loaded = lib, core, st.ModTime()
	return lib, core, nil
}

// solverInput joins the solver's scripts, then opens the call its challenges go
// into. The glue covers both shapes yt-dlp has shipped: an older lib that the core
// reads from globals, and a newer core that require()s its libraries and exports
// jsc as a default.
func solverInput(lib, core string) string {
	return lib + `
var __l = (typeof lib !== "undefined" && (lib.lib || lib)) || {};
Object.assign(globalThis, __l);
function require(name) { var r = __l[name]; if (!r) throw "Missing library: " + name; return r; }
if (typeof structuredClone !== "function") { var structuredClone = function (x) { return JSON.parse(JSON.stringify(x)); }; }
` + core + "\nconsole.log(JSON.stringify((jsc.default || jsc)("
}

// solve answers the n challenges of one player, from the cache where it can.
func (n *nSolver) solve(script *tvScript, challenges []string) (map[string]string, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := map[string]string{}
	var todo []string
	for _, c := range challenges {
		if a, ok := n.answers[script.id+":"+c]; ok {
			out[c] = a
		} else {
			todo = append(todo, c)
		}
	}
	if len(todo) == 0 {
		return out, nil
	}
	lib, core, err := n.scripts()
	if err != nil {
		return nil, err
	}
	input, _ := json.Marshal(map[string]any{
		"type": "player", "player": script.js, "output_preprocessed": false,
		"requests": []map[string]any{{"type": "n", "challenges": todo}},
	})
	var stdin bytes.Buffer
	stdin.WriteString(solverInput(lib, core))
	stdin.Write(input)
	stdin.WriteString(")));")

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	// The same sandbox yt-dlp gives the solver: no network, no files, no prompts.
	cmd := exec.CommandContext(ctx, "deno", "run", "--ext=js", "--no-code-cache", "--no-prompt", "--no-remote",
		"--no-lock", "--node-modules-dir=none", "--no-config", "--no-npm", "--cached-only", "-")
	cmd.Stdin = &stdin
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	raw, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("solver: %v: %s", err, lastLine(stderr.Bytes()))
	}
	var res struct {
		Type      string `json:"type"`
		Error     string `json:"error"`
		Responses []struct {
			Type  string            `json:"type"`
			Error string            `json:"error"`
			Data  map[string]string `json:"data"`
		} `json:"responses"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, fmt.Errorf("solver output: %w", err)
	}
	if res.Type != "result" || len(res.Responses) != 1 || res.Responses[0].Type != "result" {
		return nil, fmt.Errorf("solver: %s%s", res.Error, func() string {
			if len(res.Responses) > 0 {
				return res.Responses[0].Error
			}
			return ""
		}())
	}
	for c, a := range res.Responses[0].Data {
		n.answers[script.id+":"+c] = a
		out[c] = a
	}
	return out, nil
}

// --- Player request ----------------------------------------------------------------------

func (a *account) tvPlayer(id string, sts int) (map[string]any, error) {
	token, err := a.accessToken()
	if err != nil {
		return nil, err
	}
	body, _ := json.Marshal(map[string]any{
		"videoId": id,
		"context": map[string]any{"client": map[string]any{
			"clientName": tvClientName, "clientVersion": tvPlayVersion, "userAgent": tvPlayUserAgent, "hl": "en", "gl": "US",
		}},
		"playbackContext": map[string]any{"contentPlaybackContext": map[string]any{
			"signatureTimestamp": sts, "html5Preference": "HTML5_PREF_WANTS",
		}},
		"contentCheckOk": true, "racyCheckOk": true,
	})
	req, _ := http.NewRequest(http.MethodPost, "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", tvPlayUserAgent)
	req.Header.Set("X-YouTube-Client-Name", "7")
	req.Header.Set("X-YouTube-Client-Version", tvPlayVersion)
	req.Header.Set("Origin", "https://www.youtube.com")
	req.Header.Set("Referer", "https://www.youtube.com/tv")
	resp, err := a.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("tv player answered %d", resp.StatusCode)
	}
	var out map[string]any
	err = json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(&out)
	return out, err
}

// --- Streams -----------------------------------------------------------------------------

// dashStream is one audio-only or video-only format, read in byte ranges.
type dashStream struct {
	Itag     int
	Mime     string
	Codecs   string
	Bitrate  int
	Width    int
	Height   int
	FPS      int
	HDR      bool
	Init     [2]int
	Index    [2]int
	URL      string
	Lang     string
	LangName string
	Original bool
}

type rawFormat struct {
	Itag             int    `json:"itag"`
	URL              string `json:"url"`
	SignatureCipher  string `json:"signatureCipher"`
	MimeType         string `json:"mimeType"`
	Bitrate          int    `json:"bitrate"`
	Width            int    `json:"width"`
	Height           int    `json:"height"`
	FPS              int    `json:"fps"`
	IsDrc            bool   `json:"isDrc"`
	ApproxDurationMs string `json:"approxDurationMs"`
	ContentLength    string `json:"contentLength"`
	InitRange        struct {
		Start, End string
	} `json:"initRange"`
	IndexRange struct {
		Start, End string
	} `json:"indexRange"`
	ColorInfo struct {
		TransferCharacteristics string `json:"transferCharacteristics"`
	} `json:"colorInfo"`
	AudioTrack *struct {
		ID             string `json:"id"`
		DisplayName    string `json:"displayName"`
		AudioIsDefault bool   `json:"audioIsDefault"`
	} `json:"audioTrack"`
	XTags string `json:"xtags"`
}

type rawTVPlayer struct {
	PlayabilityStatus struct {
		Status string `json:"status"`
		Reason string `json:"reason"`
	} `json:"playabilityStatus"`
	StreamingData struct {
		AdaptiveFormats  []rawFormat `json:"adaptiveFormats"`
		ExpiresInSeconds string      `json:"expiresInSeconds"`
		HLSManifestURL   string      `json:"hlsManifestUrl"`
	} `json:"streamingData"`
	VideoDetails struct {
		VideoID          string `json:"videoId"`
		Title            string `json:"title"`
		LengthSeconds    string `json:"lengthSeconds"`
		ChannelID        string `json:"channelId"`
		ShortDescription string `json:"shortDescription"`
		ViewCount        string `json:"viewCount"`
		Author           string `json:"author"`
		IsLiveContent    bool   `json:"isLiveContent"`
		IsLive           bool   `json:"isLive"`
	} `json:"videoDetails"`
	Captions struct {
		Renderer struct {
			Tracks []struct {
				BaseURL      string `json:"baseUrl"`
				LanguageCode string `json:"languageCode"`
				Kind         string `json:"kind"`
				Name         struct {
					SimpleText string `json:"simpleText"`
					Runs       []struct {
						Text string `json:"text"`
					} `json:"runs"`
				} `json:"name"`
			} `json:"captionTracks"`
		} `json:"playerCaptionsTracklistRenderer"`
	} `json:"captions"`
	Storyboards struct {
		Spec struct {
			Spec string `json:"spec"`
		} `json:"playerStoryboardSpecRenderer"`
	} `json:"storyboards"`
}

// tvVideo is a video played the TV way, or an error that sends it to yt-dlp.
func (s *server) tvVideo(id string) (*Video, error) {
	if !s.account.signedIn() {
		return nil, errSignedOut
	}
	script, err := s.tvScripts.get()
	if err != nil {
		return nil, err
	}
	raw, err := s.account.tvPlayer(id, script.sts)
	if err != nil {
		return nil, err
	}
	b, _ := json.Marshal(raw)
	var p rawTVPlayer
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, err
	}
	if p.PlayabilityStatus.Status != "OK" {
		return nil, fmt.Errorf("%s %s", p.PlayabilityStatus.Status, p.PlayabilityStatus.Reason)
	}
	if p.VideoDetails.IsLive {
		// A live stream has no byte-range formats; yt-dlp serves its HLS.
		return nil, errors.New("live stream")
	}
	var formats []rawFormat
	challenges := map[string]bool{}
	for _, f := range p.StreamingData.AdaptiveFormats {
		if f.IsDrc || f.InitRange.End == "" || f.IndexRange.End == "" {
			continue
		}
		if f.URL == "" {
			return nil, errScrambled
		}
		if n := queryParam(f.URL, "n"); n != "" {
			challenges[n] = true
		}
		formats = append(formats, f)
	}
	if len(formats) == 0 {
		return nil, errors.New("no byte-range formats")
	}
	var list []string
	for c := range challenges {
		list = append(list, c)
	}
	answers, err := s.solver.solve(script, list)
	if err != nil {
		return nil, err
	}

	v := &Video{
		ID:          id,
		Title:       p.VideoDetails.Title,
		Description: p.VideoDetails.ShortDescription,
		Channel:     p.VideoDetails.Author,
		ChannelID:   p.VideoDetails.ChannelID,
		Chapters:    []Chapter{},
		Captions:    []Caption{},
		subs:        map[string]string{},
		audioURLs:   map[string]string{},
		DASH:        true,
	}
	v.Duration, _ = strconv.ParseFloat(p.VideoDetails.LengthSeconds, 64)
	v.Views, _ = strconv.ParseInt(p.VideoDetails.ViewCount, 10, 64)
	for _, f := range formats {
		st := dashStream{
			Itag: f.Itag, Bitrate: f.Bitrate, Width: f.Width, Height: f.Height, FPS: f.FPS,
			HDR: strings.HasSuffix(f.ColorInfo.TransferCharacteristics, "SMPTEST2084") ||
				strings.HasSuffix(f.ColorInfo.TransferCharacteristics, "ARIB_STD_B67"),
			URL: withQuery(f.URL, "n", answers[queryParam(f.URL, "n")]),
		}
		st.Mime, st.Codecs = splitMime(f.MimeType)
		st.Init = [2]int{atoi(f.InitRange.Start), atoi(f.InitRange.End)}
		st.Index = [2]int{atoi(f.IndexRange.Start), atoi(f.IndexRange.End)}
		if strings.HasPrefix(st.Mime, "audio/") {
			if t := f.AudioTrack; t != nil {
				st.Lang = strings.SplitN(t.ID, ".", 2)[0]
				st.LangName = t.DisplayName
				st.Original = strings.Contains(strings.ToLower(t.DisplayName), "original") || strings.Contains(f.XTags, "acont=original")
			}
			v.audio = append(v.audio, st)
			if codec := audioItags[strconv.Itoa(f.Itag)]; codec != "" && (v.audioURLs[codec] == "" || st.Original) {
				v.audioURLs[codec] = st.URL
			}
		} else {
			v.video = append(v.video, st)
		}
	}
	if len(v.video) == 0 || len(v.audio) == 0 {
		return nil, errors.New("no video or no audio stream")
	}
	// A single audio language counts as the original.
	if langs := audioLangs(v.audio); len(langs) == 1 {
		for i := range v.audio {
			v.audio[i].Original = true
		}
	}

	for _, t := range p.Captions.Renderer.Tracks {
		auto := t.Kind == "asr"
		name := t.Name.SimpleText
		for _, r := range t.Name.Runs {
			name += r.Text
		}
		key := captionKey(t.LanguageCode, auto)
		if _, dup := v.subs[key]; dup || t.BaseURL == "" {
			continue
		}
		v.subs[key] = withQuery(t.BaseURL, "fmt", "vtt")
		label := first(name, t.LanguageCode)
		if auto && !strings.Contains(label, "auto") {
			label += " (auto)"
		}
		v.Captions = append(v.Captions, Caption{Lang: t.LanguageCode, Name: label, Auto: auto})
	}
	v.Storyboard = parseStoryboard(p.Storyboards.Spec.Spec, v.Duration)
	v.availableAt = time.Now().Add(adWait(raw))
	// The TV player names nothing: no title, channel or description.
	s.watchMetadata(v)

	v.expires = time.Now().Add(5 * time.Hour)
	if sec, err := strconv.Atoi(p.StreamingData.ExpiresInSeconds); err == nil && sec > 3600 {
		v.expires = time.Now().Add(time.Duration(sec)*time.Second - 30*time.Minute)
	}
	return v, nil
}

// watchMetadata fills in what the watch page shows. oEmbed has the title as
// uploaded, where the web watch data would translate it; the rest comes from the
// watch data, which no bot check guards. Either failing leaves its fields empty.
func (s *server) watchMetadata(v *Video) {
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		var o struct {
			Title  string `json:"title"`
			Author string `json:"author_name"`
		}
		resp, err := s.client.Get("https://www.youtube.com/oembed?format=json&url=" + url.QueryEscape("https://www.youtube.com/watch?v="+v.ID))
		if err != nil {
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusOK && json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&o) == nil {
			v.Title = first(o.Title, v.Title)
			v.Channel = first(v.Channel, o.Author)
		}
	}()
	var next map[string]any
	go func() {
		defer wg.Done()
		body, _ := json.Marshal(map[string]any{"videoId": v.ID, "context": map[string]any{"client": map[string]any{
			"clientName": "WEB", "clientVersion": webClientVersion, "hl": "en", "gl": "US",
		}}})
		req, _ := http.NewRequest(http.MethodPost, "https://www.youtube.com/youtubei/v1/next?prettyPrint=false", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", webUserAgent)
		resp, err := s.client.Do(req)
		if err != nil {
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			_ = json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(&next)
		}
	}()
	wg.Wait()
	primary, _ := find(next, "videoPrimaryInfoRenderer").(map[string]any)
	secondary, _ := find(next, "videoSecondaryInfoRenderer").(map[string]any)
	if v.Title == "" {
		v.Title = textOf(primary["title"])
	}
	if owner, ok := find(secondary["owner"], "videoOwnerRenderer").(map[string]any); ok && v.Channel == "" {
		v.Channel = textOf(owner["title"])
	}
	if vc, ok := find(primary["viewCount"], "videoViewCountRenderer").(map[string]any); ok {
		v.Views, _ = strconv.ParseInt(digitsOnly(textOf(vc["viewCount"])), 10, 64)
	}
	if t, err := time.Parse("Jan 2, 2006", strings.TrimPrefix(textOf(primary["dateText"]), "Premiered ")); err == nil {
		v.Published = t.Unix()
	}
	if d, ok := secondary["attributedDescription"].(map[string]any); ok {
		v.Description, _ = d["content"].(string)
	}
	if v.Title == "" {
		v.Title = v.ID
	}
}

func digitsOnly(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func audioLangs(audio []dashStream) map[string]bool {
	out := map[string]bool{}
	for _, a := range audio {
		out[a.Lang] = true
	}
	return out
}

// parseStoryboard reads the spec of preview sprites: a base URL, then one level
// per "|", the sharpest last.
func parseStoryboard(spec string, duration float64) *Storyboard {
	parts := strings.Split(spec, "|")
	if len(parts) < 2 || duration <= 0 {
		return nil
	}
	base := parts[0]
	level := len(parts) - 2
	args := strings.Split(parts[len(parts)-1], "#")
	if len(args) != 8 {
		return nil
	}
	w, h, count, cols, rows := atoi(args[0]), atoi(args[1]), atoi(args[2]), atoi(args[3]), atoi(args[4])
	if w == 0 || h == 0 || count == 0 || cols == 0 || rows == 0 {
		return nil
	}
	u := strings.ReplaceAll(strings.ReplaceAll(base, "$L", strconv.Itoa(level)), "$N", args[6]) + "&sigh=" + args[7]
	sheets := int(math.Ceil(float64(count) / float64(cols*rows)))
	sb := &Storyboard{Width: w, Height: h, Rows: rows, Cols: cols, Interval: duration / float64(count)}
	for i := 0; i < sheets; i++ {
		sb.Sheets = append(sb.Sheets, strings.ReplaceAll(u, "$M", strconv.Itoa(i)))
	}
	return sb
}

func splitMime(m string) (string, string) {
	mime, rest, _ := strings.Cut(m, ";")
	_, codecs, _ := strings.Cut(rest, "codecs=")
	return strings.TrimSpace(mime), strings.Trim(strings.TrimSpace(codecs), `"`)
}

func atoi(s string) int {
	n, _ := strconv.Atoi(s)
	return n
}

func queryParam(u, key string) string {
	p, err := url.Parse(u)
	if err != nil {
		return ""
	}
	return p.Query().Get(key)
}

func withQuery(u, key, value string) string {
	if value == "" {
		return u
	}
	p, err := url.Parse(u)
	if err != nil {
		return u
	}
	q := p.Query()
	q.Set(key, value)
	p.RawQuery = q.Encode()
	return p.String()
}

// --- Byte ranges for yt-dlp's formats ----------------------------------------------------

type rangeKey struct {
	itag int
	clen string
}

type byteRanges struct{ init, index [2]int }

// pageRanges reads the init and index ranges of every format in the player
// responses yt-dlp saved, by itag and length, which tell apart the audio
// languages one itag comes in.
func pageRanges(dir string) map[rangeKey]byteRanges {
	out := map[rangeKey]byteRanges{}
	files, _ := os.ReadDir(dir)
	for _, f := range files {
		if strings.Contains(f.Name(), "_s_player_") {
			continue
		}
		b, err := os.ReadFile(dir + "/" + f.Name())
		if err != nil || len(b) == 0 || b[0] != '{' {
			continue
		}
		var p struct {
			StreamingData struct {
				AdaptiveFormats []rawFormat `json:"adaptiveFormats"`
			} `json:"streamingData"`
		}
		if json.Unmarshal(b, &p) != nil {
			continue
		}
		for _, af := range p.StreamingData.AdaptiveFormats {
			if af.IndexRange.End == "" || af.ContentLength == "" {
				continue
			}
			out[rangeKey{af.Itag, af.ContentLength}] = byteRanges{
				init:  [2]int{atoi(af.InitRange.Start), atoi(af.InitRange.End)},
				index: [2]int{atoi(af.IndexRange.Start), atoi(af.IndexRange.End)},
			}
		}
	}
	return out
}

// addDashStreams turns yt-dlp's audio-only and video-only formats into DASH
// streams where their byte ranges are known, so a video yt-dlp resolves plays
// the same way as one played the TV way.
func addDashStreams(v *Video, r rawVideo, ranges map[rangeKey]byteRanges) {
	for _, f := range r.Formats {
		if f.Protocol != "https" || f.URL == "" || strings.Contains(f.FormatID, "drc") {
			continue
		}
		isVideo := f.Vcodec != "" && f.Vcodec != "none" && f.Acodec == "none"
		isAudio := f.Acodec != "" && f.Acodec != "none" && f.Vcodec == "none"
		if !isVideo && !isAudio {
			continue
		}
		itag := atoi(strings.SplitN(f.FormatID, "-", 2)[0])
		rg, ok := ranges[rangeKey{itag, queryParam(f.URL, "clen")}]
		if !ok {
			continue
		}
		bitrate := int(f.Tbr * 1000)
		if bitrate == 0 && r.Duration > 0 {
			bitrate = int(f.Filesize * 8 / r.Duration)
		}
		ext := f.Ext
		if ext == "m4a" {
			ext = "mp4"
		}
		st := dashStream{Itag: itag, Bitrate: max(bitrate, 1), Width: f.Width, Height: f.Height, FPS: int(math.Round(f.FPS)),
			HDR: f.DynRange != "" && f.DynRange != "SDR", Init: rg.init, Index: rg.index, URL: f.URL}
		if isVideo {
			st.Mime, st.Codecs = "video/"+ext, f.Vcodec
			v.video = append(v.video, st)
			continue
		}
		st.Mime, st.Codecs = "audio/"+ext, f.Acodec
		st.Lang = f.Language
		st.Original = strings.Contains(strings.ToLower(f.FormatNote), "original")
		st.LangName = languageName(first(f.Language, "und"))
		if st.Original {
			st.LangName += " original"
		}
		v.audio = append(v.audio, st)
	}
	if len(v.video) == 0 || len(v.audio) == 0 {
		v.video, v.audio = nil, nil
		return
	}
	if len(audioLangs(v.audio)) == 1 {
		for i := range v.audio {
			v.audio[i].Original = true
		}
	}
	v.DASH = true
}

// --- DASH manifest -----------------------------------------------------------------------

// dashFamilies maps a format the player asks for to the codecs it plays, in the
// order a missing one falls back.
var dashFamilies = map[string][]string{
	"hdr": {"vp9hdr", "vp9", "avc"},
	"vp9": {"vp9", "avc"},
	"av1": {"av1", "vp9", "avc"},
	"avc": {"avc"},
}

func streamFamily(s dashStream) string {
	switch {
	case strings.HasPrefix(s.Codecs, "vp9") || strings.HasPrefix(s.Codecs, "vp09"):
		if s.HDR {
			return "vp9hdr"
		}
		return "vp9"
	case strings.HasPrefix(s.Codecs, "av01"):
		return "av1"
	default:
		return "avc"
	}
}

// dashVariants lists every video quality of a DASH video by the profile the
// player asks for to get it, as listVariants does for HLS.
func dashVariants(v *Video) []Variant {
	profile := map[string]string{"vp9hdr": "hdr", "vp9": "vp9", "av1": "av1", "avc": "avc"}
	seen := map[string]bool{}
	out := []Variant{}
	for _, s := range v.video {
		vr := Variant{Profile: profile[streamFamily(s)], Height: s.Height, FPS: float64(s.FPS), Bandwidth: s.Bitrate}
		key := fmt.Sprintf("%s/%d/%d", vr.Profile, vr.Height, s.FPS)
		if !seen[key] {
			seen[key] = true
			out = append(out, vr)
		}
	}
	return out
}

// dashManifest is an MPD of one video family up to maxHeight, and every audio
// language as its own adaptation set, original first.
func dashManifest(v *Video, profile string, maxHeight int) string {
	families, ok := dashFamilies[profile]
	if !ok {
		families = dashFamilies["avc"]
	}
	var video []dashStream
	for _, fam := range families {
		for _, s := range v.video {
			if streamFamily(s) == fam && (maxHeight == 0 || s.Height <= maxHeight) {
				video = append(video, s)
			}
		}
		if len(video) > 0 {
			break
		}
	}
	if len(video) == 0 {
		video = v.video
	}
	sort.Slice(video, func(i, j int) bool { return video[i].Bitrate > video[j].Bitrate })

	var b strings.Builder
	fmt.Fprintf(&b, `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" minBufferTime="PT1.5S" mediaPresentationDuration="PT%.3fS">
<Period>
`, v.Duration)
	writeSet := func(mime, lang, label string, main bool, streams []dashStream) {
		fmt.Fprintf(&b, `<AdaptationSet mimeType="%s" subsegmentAlignment="true"`, mime)
		if lang != "" {
			fmt.Fprintf(&b, ` lang="%s" label="%s"`, xmlEscape(lang), xmlEscape(label))
		}
		b.WriteString(">\n")
		if main {
			b.WriteString(`<Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>` + "\n")
		}
		for _, s := range streams {
			fmt.Fprintf(&b, `<Representation id="%d-%s" codecs="%s" bandwidth="%d"`, s.Itag, xmlEscape(s.Lang), xmlEscape(s.Codecs), s.Bitrate)
			if s.Height > 0 {
				fmt.Fprintf(&b, ` width="%d" height="%d" frameRate="%d"`, s.Width, s.Height, s.FPS)
			}
			b.WriteString(">")
			if s.HDR {
				b.WriteString(`<SupplementalProperty schemeIdUri="urn:mpeg:mpegB:cicp:TransferCharacteristics" value="16"/>`)
			}
			fmt.Fprintf(&b, `<BaseURL>/api/hls/s?u=%s</BaseURL><SegmentBase indexRange="%d-%d"><Initialization range="%d-%d"/></SegmentBase></Representation>`+"\n",
				encodeURL(s.URL), s.Index[0], s.Index[1], s.Init[0], s.Init[1])
		}
		b.WriteString("</AdaptationSet>\n")
	}
	byMime := map[string][]dashStream{}
	var mimes []string
	for _, s := range video {
		if byMime[s.Mime] == nil {
			mimes = append(mimes, s.Mime)
		}
		byMime[s.Mime] = append(byMime[s.Mime], s)
	}
	for _, m := range mimes {
		writeSet(m, "", "", false, byMime[m])
	}

	type key struct{ lang, mime string }
	sets := map[key][]dashStream{}
	var order []key
	audio := append([]dashStream(nil), v.audio...)
	sort.SliceStable(audio, func(i, j int) bool { return audio[i].Original && !audio[j].Original })
	for _, s := range audio {
		k := key{s.Lang, s.Mime}
		if sets[k] == nil {
			order = append(order, k)
		}
		sets[k] = append(sets[k], s)
	}
	for _, k := range order {
		ss := sets[k]
		sort.Slice(ss, func(i, j int) bool { return ss[i].Bitrate > ss[j].Bitrate })
		lang := first(k.lang, "und")
		writeSet(k.mime, lang, first(ss[0].LangName, languageName(lang)), ss[0].Original, ss)
	}
	b.WriteString("</Period>\n</MPD>\n")
	return b.String()
}

var xmlEscaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&apos;")

func xmlEscape(s string) string { return xmlEscaper.Replace(s) }

func (s *server) handleDash(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !videoIDRe.MatchString(id) {
		httpError(w, http.StatusBadRequest, errors.New("bad video id"))
		return
	}
	v, err := s.video(id, false)
	if err != nil {
		ytFail(w, err)
		return
	}
	if !s.waitAvailable(r, v) {
		return
	}
	if !v.DASH {
		httpError(w, http.StatusNotFound, errors.New("no DASH stream"))
		return
	}
	maxHeight, _ := strconv.Atoi(r.URL.Query().Get("max"))
	w.Header().Set("Content-Type", "application/dash+xml")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = io.WriteString(w, dashManifest(v, r.URL.Query().Get("codec"), maxHeight))
}

// adWait is how long YouTube withholds the streams for the pre-roll ads it
// would show: each ad's length, or its skip time where it can be skipped.
func adWait(p map[string]any) time.Duration {
	var ads []map[string]any
	placements, _ := p["adPlacements"].([]any)
	for _, x := range placements {
		pr, _ := path(x, "adPlacementRenderer").(map[string]any)
		if path(pr, "config", "adPlacementConfig", "kind") == "AD_PLACEMENT_KIND_START" {
			if ad, ok := path(pr, "renderer", "instreamVideoAdRenderer").(map[string]any); ok {
				ads = append(ads, ad)
			}
		}
	}
	slots, _ := p["adSlots"].([]any)
	for _, x := range slots {
		sr, _ := path(x, "adSlotRenderer").(map[string]any)
		if path(sr, "adSlotMetadata", "triggerEvent") != "SLOT_TRIGGER_EVENT_BEFORE_CONTENT" {
			continue
		}
		content := path(sr, "fulfillmentContent", "fulfilledLayout", "playerBytesAdLayoutRenderer", "renderingContent")
		if ad, ok := path(content, "instreamVideoAdRenderer").(map[string]any); ok {
			ads = append(ads, ad)
		}
		layouts, _ := path(content, "playerBytesSequentialLayoutRenderer", "sequentialLayouts").([]any)
		for _, l := range layouts {
			if ad, ok := path(l, "playerBytesAdLayoutRenderer", "renderingContent", "instreamVideoAdRenderer").(map[string]any); ok {
				ads = append(ads, ad)
			}
		}
	}
	var total time.Duration
	for _, ad := range ads {
		if ms, ok := ad["skipOffsetMilliseconds"].(float64); ok {
			total += time.Duration(ms) * time.Millisecond
			continue
		}
		vars, _ := ad["playerVars"].(string)
		q, _ := url.ParseQuery(vars)
		total += time.Duration(atoi(q.Get("length_seconds"))) * time.Second
	}
	return total
}

// path walks nested JSON objects by key.
func path(o any, keys ...string) any {
	for _, k := range keys {
		m, ok := o.(map[string]any)
		if !ok {
			return nil
		}
		o = m[k]
	}
	return o
}

// waitAvailable holds a stream request until YouTube serves the video's
// streams; fetched sooner, every one is refused with 403. False when the
// client left meanwhile.
func (s *server) waitAvailable(r *http.Request, v *Video) bool {
	wait := time.Until(v.availableAt)
	if wait <= 0 {
		return true
	}
	select {
	case <-time.After(min(wait, 2*time.Minute)):
		return true
	case <-r.Context().Done():
		return false
	}
}

// logTVFallback notes why a video went to yt-dlp; being signed out is not news.
func logTVFallback(id string, err error) {
	if errors.Is(err, errSignedOut) {
		return
	}
	log.Printf("tv: %s: %v; using yt-dlp", id, err)
}
