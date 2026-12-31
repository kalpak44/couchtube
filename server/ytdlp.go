package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ytdlp runs yt-dlp as a short-lived subprocess. Its memory is released when the
// process exits, so the server itself stays small between requests.
type ytdlp struct {
	bin      string
	cacheDir string
	sem      chan struct{}

	// cookies is the signed-in browser session yt-dlp sends, without which
	// YouTube answers the server's IP with "Sign in to confirm you're not a bot".
	cookies   string
	cookiesMu sync.Mutex
}

func newYTDLP(bin, cacheDir, cookies string, procs int) *ytdlp {
	return &ytdlp{bin: bin, cacheDir: cacheDir, cookies: cookies, sem: make(chan struct{}, procs)}
}

func (y *ytdlp) hasCookies() bool {
	_, err := os.Stat(y.cookies)
	return err == nil
}

// cookiesSignedIn reports whether the stored session is still signed in.
// YouTube drops LOGIN_INFO when it signs a session out, and yt-dlp then runs
// anonymously into the bot check.
func (y *ytdlp) cookiesSignedIn() bool {
	y.cookiesMu.Lock()
	defer y.cookiesMu.Unlock()
	b, err := os.ReadFile(y.cookies)
	return err == nil && signedInJar(b)
}

func signedInJar(b []byte) bool {
	return bytes.Contains(b, []byte("\tLOGIN_INFO\t"))
}

// setCookies takes a Netscape cookies.txt exported from a signed-in browser.
func (y *ytdlp) setCookies(b []byte) error {
	if !bytes.Contains(b, []byte(".youtube.com\t")) {
		return errors.New("not a cookies.txt with youtube.com cookies")
	}
	y.cookiesMu.Lock()
	defer y.cookiesMu.Unlock()
	tmp := y.cookies + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, y.cookies)
}

func (y *ytdlp) clearCookies() {
	y.cookiesMu.Lock()
	defer y.cookiesMu.Unlock()
	_ = os.Remove(y.cookies)
}

// cookieCopy gives each run its own copy, because yt-dlp rewrites the file on
// exit and two runs writing one file at once would corrupt it.
func (y *ytdlp) cookieCopy() string {
	y.cookiesMu.Lock()
	defer y.cookiesMu.Unlock()
	b, err := os.ReadFile(y.cookies)
	if err != nil {
		return ""
	}
	f, err := os.CreateTemp(filepath.Dir(y.cookies), "cookies-*.txt")
	if err != nil {
		return ""
	}
	_, werr := f.Write(b)
	if cerr := f.Close(); werr != nil || cerr != nil {
		_ = os.Remove(f.Name())
		return ""
	}
	return f.Name()
}

// keepCookies saves the session YouTube rotated during a successful run, unless
// the cookies were removed or replaced meanwhile.
func (y *ytdlp) keepCookies(copyPath string, ok bool, before time.Time) {
	y.cookiesMu.Lock()
	defer y.cookiesMu.Unlock()
	st, err := os.Stat(y.cookies)
	b, _ := os.ReadFile(copyPath)
	// A session YouTube signed out is not saved over the uploaded one.
	if !ok || err != nil || st.ModTime().After(before) || !signedInJar(b) {
		_ = os.Remove(copyPath)
		return
	}
	_ = os.Rename(copyPath, y.cookies)
}

type ytError struct{ msg string }

func (e *ytError) Error() string { return e.msg }

func (y *ytdlp) run(args ...string) ([]byte, error) {
	return y.runWith(nil, args...)
}

// runWith passes ytArgs as YouTube extractor arguments, joined with the ones
// the cookies need: a second --extractor-args for youtube would replace the first.
func (y *ytdlp) runWith(ytArgs []string, args ...string) ([]byte, error) {
	return y.runIn("", ytArgs, args...)
}

// runIn runs yt-dlp in dir, where --write-pages saves what it downloads.
func (y *ytdlp) runIn(dir string, ytArgs []string, args ...string) ([]byte, error) {
	y.sem <- struct{}{}
	defer func() { <-y.sem }()

	// Not the request context: a cancelled request must not fail the other
	// callers waiting on the same cached load.
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	full := []string{"--ignore-config", "--no-warnings", "--no-progress",
		"--cache-dir", y.cacheDir, "-J"}
	started := time.Now()
	jar := y.cookieCopy()
	if jar != "" {
		// Signed in, yt-dlp skips the clients that serve HLS; web_safari is the one
		// that takes cookies and still returns a master playlist.
		full = append(full, "--cookies", jar)
		ytArgs = append([]string{"player_client=default,web_safari"}, ytArgs...)
	}
	if len(ytArgs) > 0 {
		full = append(full, "--extractor-args", "youtube:"+strings.Join(ytArgs, ";"))
	}
	cmd := exec.CommandContext(ctx, y.bin, append(full, args...)...)
	cmd.Dir = dir
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if jar != "" {
		y.keepCookies(jar, err == nil, started)
	}
	if err != nil {
		msg := lastErrorLine(stderr.String(), err)
		if strings.Contains(msg, "not a bot") {
			msg = y.botCheckMessage()
		}
		return nil, &ytError{msg: msg}
	}
	return out, nil
}

// botCheckMessage replaces yt-dlp's advice, which names command-line flags, with
// what to do in CouchTube.
func (y *ytdlp) botCheckMessage() string {
	switch {
	case !y.hasCookies():
		return "YouTube wants this server signed in. Upload YouTube cookies on a phone or computer: Settings → Playback cookies."
	case !y.cookiesSignedIn():
		return "YouTube signed out the playback cookies. Upload new ones on a phone or computer: Settings → Playback cookies."
	default:
		return "YouTube refused this video even with the playback cookies. Upload fresh ones on a phone or computer: Settings → Playback cookies."
	}
}

func lastErrorLine(stderr string, err error) string {
	lines := strings.Split(strings.TrimSpace(stderr), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); strings.HasPrefix(l, "ERROR:") {
			l = strings.TrimPrefix(l, "ERROR: ")
			if j := strings.Index(l, ": "); strings.HasPrefix(l, "[") && j > 0 {
				l = l[j+2:]
			}
			return l
		}
	}
	return fmt.Sprintf("yt-dlp failed: %v", err)
}

// updateLoop keeps yt-dlp current, since YouTube changes break older releases.
func (y *ytdlp) updateLoop(ctx context.Context) {
	for {
		cmd := exec.CommandContext(ctx, y.bin, "-U")
		out, err := cmd.CombinedOutput()
		if err != nil {
			log.Printf("yt-dlp update failed: %v: %s", err, bytes.TrimSpace(out))
		} else {
			log.Printf("yt-dlp: %s", lastLine(out))
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(24 * time.Hour):
		}
	}
}

func lastLine(b []byte) string {
	s := strings.TrimSpace(string(b))
	if i := strings.LastIndex(s, "\n"); i >= 0 {
		return s[i+1:]
	}
	return s
}

// --- Listings --------------------------------------------------------------------------

type Item struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	Channel   string  `json:"channel,omitempty"`
	ChannelID string  `json:"channelId,omitempty"`
	Duration  float64 `json:"duration,omitempty"`
	Views     int64   `json:"views,omitempty"`
	Published int64   `json:"published,omitempty"`
	Live      bool    `json:"live,omitempty"`
	// Watched is the fraction YouTube's red bar shows, for a signed-in account.
	Watched float64 `json:"watched,omitempty"`
}

type flatEntry struct {
	Type       string  `json:"_type"`
	IEKey      string  `json:"ie_key"`
	ID         string  `json:"id"`
	URL        string  `json:"url"`
	Title      string  `json:"title"`
	Channel    string  `json:"channel"`
	Uploader   string  `json:"uploader"`
	ChannelID  string  `json:"channel_id"`
	Duration   float64 `json:"duration"`
	ViewCount  float64 `json:"view_count"`
	Timestamp  float64 `json:"timestamp"`
	LiveStatus string  `json:"live_status"`
}

type thumb struct {
	ID  string `json:"id"`
	URL string `json:"url"`
}

type flatPlaylist struct {
	ID          string      `json:"id"`
	Channel     string      `json:"channel"`
	ChannelID   string      `json:"channel_id"`
	Description string      `json:"description"`
	Followers   float64     `json:"channel_follower_count"`
	Thumbnails  []thumb     `json:"thumbnails"`
	Entries     []flatEntry `json:"entries"`
}

func (y *ytdlp) flat(url string, start, end int) (*flatPlaylist, error) {
	return y.flatLang(url, start, end, "")
}

// flatLang asks YouTube in lang, which ranks results in that language higher
// and titles them in it.
func (y *ytdlp) flatLang(url string, start, end int, lang string) (*flatPlaylist, error) {
	var ytArgs []string
	if lang != "" {
		ytArgs = []string{"lang=" + lang}
	}
	out, err := y.runWith(ytArgs, "--flat-playlist", "-I", fmt.Sprintf("%d:%d", start, end), url)
	if err != nil {
		return nil, err
	}
	var p flatPlaylist
	if err := json.Unmarshal(out, &p); err != nil {
		return nil, err
	}
	return &p, nil
}

func (p *flatPlaylist) items(fallbackChannel, fallbackID string) []Item {
	items := make([]Item, 0, len(p.Entries))
	for _, e := range p.Entries {
		if e.IEKey != "Youtube" || len(e.ID) != 11 {
			continue
		}
		it := Item{
			ID:        e.ID,
			Title:     e.Title,
			Channel:   first(e.Channel, e.Uploader, fallbackChannel),
			ChannelID: first(e.ChannelID, fallbackID),
			Duration:  e.Duration,
			Views:     int64(e.ViewCount),
			Published: int64(e.Timestamp),
			Live:      e.LiveStatus == "is_live",
		}
		items = append(items, it)
	}
	return items
}

func first(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}

// --- Videos ----------------------------------------------------------------------------

type Chapter struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Title string  `json:"title"`
}

// Storyboard is the sprite sheets of preview frames shown while scrubbing:
// frame i is tile i%(rows*cols) of sheet i/(rows*cols), one every interval.
type Storyboard struct {
	Sheets   []string `json:"sheets"`
	Width    int      `json:"width"`
	Height   int      `json:"height"`
	Rows     int      `json:"rows"`
	Cols     int      `json:"cols"`
	Interval float64  `json:"interval"`
}

type Caption struct {
	Lang string `json:"lang"`
	Name string `json:"name"`
	Auto bool   `json:"auto"`
}

type Video struct {
	ID          string      `json:"id"`
	Title       string      `json:"title"`
	Description string      `json:"description"`
	Channel     string      `json:"channel"`
	ChannelID   string      `json:"channelId"`
	Duration    float64     `json:"duration"`
	Views       int64       `json:"views"`
	Likes       int64       `json:"likes"`
	Published   int64       `json:"published"`
	Live        bool        `json:"live"`
	HLS         bool        `json:"hls"`
	Progressive bool        `json:"progressive"`
	Chapters    []Chapter   `json:"chapters"`
	Captions    []Caption   `json:"captions"`
	Storyboard  *Storyboard `json:"storyboard,omitempty"`
	// DASH is set for a video played the TV way, from /api/dash/{id}/manifest.mpd.
	DASH bool `json:"dash"`

	video     []dashStream
	audio     []dashStream
	masterURL string
	progURL   string
	// Audio-only streams for music: Opus (itag 251) and AAC (itag 140).
	audioURLs map[string]string
	subs      map[string]string
	expires   time.Time
}

type rawSub struct {
	Ext  string `json:"ext"`
	URL  string `json:"url"`
	Name string `json:"name"`
}

type rawVideo struct {
	ID          string  `json:"id"`
	Title       string  `json:"title"`
	Description string  `json:"description"`
	Channel     string  `json:"channel"`
	Uploader    string  `json:"uploader"`
	ChannelID   string  `json:"channel_id"`
	Duration    float64 `json:"duration"`
	ViewCount   float64 `json:"view_count"`
	LikeCount   float64 `json:"like_count"`
	UploadDate  string  `json:"upload_date"`
	Timestamp   float64 `json:"timestamp"`
	IsLive      bool    `json:"is_live"`
	Chapters    []struct {
		Start float64 `json:"start_time"`
		End   float64 `json:"end_time"`
		Title string  `json:"title"`
	} `json:"chapters"`
	Formats []struct {
		FormatID    string  `json:"format_id"`
		URL         string  `json:"url"`
		ManifestURL string  `json:"manifest_url"`
		Protocol    string  `json:"protocol"`
		FormatNote  string  `json:"format_note"`
		Ext         string  `json:"ext"`
		Vcodec      string  `json:"vcodec"`
		Acodec      string  `json:"acodec"`
		Tbr         float64 `json:"tbr"`
		Filesize    float64 `json:"filesize"`
		Language    string  `json:"language"`
		DynRange    string  `json:"dynamic_range"`
		AvailableAt float64 `json:"available_at"`
		Width       int     `json:"width"`
		Height      int     `json:"height"`
		Rows        int     `json:"rows"`
		Columns     int     `json:"columns"`
		FPS         float64 `json:"fps"`
		Fragments   []struct {
			URL string `json:"url"`
		} `json:"fragments"`
	} `json:"formats"`
	Subtitles map[string][]rawSub `json:"subtitles"`
	AutoCaps  map[string][]rawSub `json:"automatic_captions"`
}

var audioItags = map[string]string{"251": "opus", "140": "aac"}

var expireRe = regexp.MustCompile(`expire[/=](\d+)`)

func (y *ytdlp) video(id string) (*Video, error) {
	// The player responses yt-dlp saves carry each format's byte ranges, which
	// its JSON leaves out and a DASH manifest needs.
	pages, err := os.MkdirTemp("", "ytdlp-pages-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(pages)
	out, err := y.runIn(pages, nil, "--write-pages", "https://www.youtube.com/watch?v="+id)
	if err != nil {
		return nil, err
	}
	var r rawVideo
	if err := json.Unmarshal(out, &r); err != nil {
		return nil, err
	}
	v := &Video{
		ID:          r.ID,
		Title:       r.Title,
		Description: r.Description,
		Channel:     first(r.Channel, r.Uploader),
		ChannelID:   r.ChannelID,
		Duration:    r.Duration,
		Views:       int64(r.ViewCount),
		Likes:       int64(r.LikeCount),
		Published:   int64(r.Timestamp),
		Live:        r.IsLive,
		Chapters:    []Chapter{},
		Captions:    []Caption{},
		subs:        map[string]string{},
		audioURLs:   map[string]string{},
	}
	if v.Published == 0 {
		if t, err := time.Parse("20060102", r.UploadDate); err == nil {
			v.Published = t.Unix()
		}
	}
	for _, c := range r.Chapters {
		v.Chapters = append(v.Chapters, Chapter{Start: c.Start, End: c.End, Title: c.Title})
	}
	for _, f := range r.Formats {
		if f.Protocol == "m3u8_native" && f.ManifestURL != "" && v.masterURL == "" {
			v.masterURL = f.ManifestURL
		}
		if f.FormatID == "18" && f.Protocol == "https" {
			v.progURL = f.URL
		}
		if codec := audioItags[strings.SplitN(f.FormatID, "-", 2)[0]]; codec != "" && f.Protocol == "https" && f.URL != "" {
			// A dubbed video lists one per language; the original track wins, and
			// the drc copies are skipped for their compressed dynamics.
			original := f.FormatID == strings.SplitN(f.FormatID, "-", 2)[0] || strings.Contains(f.FormatNote, "original")
			if !strings.Contains(f.FormatID, "drc") && (v.audioURLs[codec] == "" || original) {
				v.audioURLs[codec] = f.URL
			}
		}
		// sb0 is the sharpest; sb1 stands in when a video has no sb0.
		if (f.FormatID == "sb0" || (f.FormatID == "sb1" && v.Storyboard == nil)) &&
			f.FPS > 0 && f.Rows > 0 && f.Columns > 0 && len(f.Fragments) > 0 {
			sb := &Storyboard{Width: f.Width, Height: f.Height, Rows: f.Rows, Cols: f.Columns, Interval: 1 / f.FPS}
			for _, fr := range f.Fragments {
				sb.Sheets = append(sb.Sheets, fr.URL)
			}
			v.Storyboard = sb
		}
	}
	addDashStreams(v, r, pageRanges(pages))
	waitAvailable(r)
	v.HLS = v.masterURL != ""
	v.Progressive = v.progURL != ""
	if !v.HLS && !v.Progressive && !v.DASH {
		return nil, &ytError{msg: "No playable stream for this video"}
	}

	v.expires = time.Now().Add(5 * time.Hour)
	if m := expireRe.FindStringSubmatch(first(v.masterURL, v.progURL)); m != nil {
		if sec, err := strconv.ParseInt(m[1], 10, 64); err == nil {
			if exp := time.Unix(sec, 0).Add(-30 * time.Minute); exp.Before(v.expires) {
				v.expires = exp
			}
		}
	}

	addCaptions(v, r.Subtitles, false)
	addCaptions(v, r.AutoCaps, true)
	return v, nil
}

// waitAvailable holds a freshly resolved video until YouTube serves its streams:
// fetched earlier, every request is refused with 403 for about two seconds.
func waitAvailable(r rawVideo) {
	var at float64
	for _, f := range r.Formats {
		at = max(at, f.AvailableAt)
	}
	if wait := time.Until(time.Unix(int64(at), 0).Add(500 * time.Millisecond)); wait > 0 {
		time.Sleep(min(wait, 15*time.Second))
	}
}

// addCaptions keeps uploaded tracks in every language, and of the automatic ones
// only the speech-recognised original plus an English translation.
func addCaptions(v *Video, tracks map[string][]rawSub, auto bool) {
	langs := make([]string, 0, len(tracks))
	for lang := range tracks {
		langs = append(langs, lang)
	}
	sort.Strings(langs)
	for _, lang := range langs {
		if lang == "live_chat" {
			continue
		}
		if auto && !strings.HasSuffix(lang, "-orig") && lang != "en" {
			continue
		}
		for _, t := range tracks[lang] {
			if t.Ext != "vtt" {
				continue
			}
			key := captionKey(lang, auto)
			if _, dup := v.subs[key]; dup {
				break
			}
			v.subs[key] = t.URL
			name := first(t.Name, lang)
			if auto {
				name += " (auto)"
			}
			v.Captions = append(v.Captions, Caption{Lang: lang, Name: name, Auto: auto})
			break
		}
	}
}

func captionKey(lang string, auto bool) string {
	if auto {
		return "auto:" + lang
	}
	return lang
}
