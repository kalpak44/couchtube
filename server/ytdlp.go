package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ytdlp runs yt-dlp as a short-lived subprocess. Its memory is released when the
// process exits, so the server itself stays small between requests.
type ytdlp struct {
	bin      string
	cacheDir string
	sem      chan struct{}
}

func newYTDLP(bin, cacheDir string, procs int) *ytdlp {
	return &ytdlp{bin: bin, cacheDir: cacheDir, sem: make(chan struct{}, procs)}
}

type ytError struct{ msg string }

func (e *ytError) Error() string { return e.msg }

func (y *ytdlp) run(args ...string) ([]byte, error) {
	y.sem <- struct{}{}
	defer func() { <-y.sem }()

	// Not the request context: a cancelled request must not fail the other
	// callers waiting on the same cached load.
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	full := append([]string{"--ignore-config", "--no-warnings", "--no-progress",
		"--cache-dir", y.cacheDir, "-J"}, args...)
	cmd := exec.CommandContext(ctx, y.bin, full...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, &ytError{msg: lastErrorLine(stderr.String(), err)}
	}
	return out, nil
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
	out, err := y.run("--flat-playlist", "-I", fmt.Sprintf("%d:%d", start, end), url)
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

	masterURL string
	progURL   string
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

var expireRe = regexp.MustCompile(`expire[/=](\d+)`)

func (y *ytdlp) video(id string) (*Video, error) {
	out, err := y.run("https://www.youtube.com/watch?v=" + id)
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
	v.HLS = v.masterURL != ""
	v.Progressive = v.progURL != ""
	if !v.HLS && !v.Progressive {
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
