package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Stream URLs are locked to the server's IP and googlevideo sends no CORS
// headers, so the browser can only reach them through this proxy. The host
// allowlist keeps it from becoming an open proxy.

func encodeURL(u string) string { return base64.RawURLEncoding.EncodeToString([]byte(u)) }

func decodeURL(s string, allow func(host string) bool) (string, error) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return "", err
	}
	u, err := url.Parse(string(b))
	if err != nil {
		return "", err
	}
	if u.Scheme != "https" || !allow(u.Hostname()) {
		return "", errors.New("host not allowed")
	}
	return u.String(), nil
}

func manifestHost(h string) bool { return h == "manifest.googlevideo.com" }
func mediaHost(h string) bool    { return strings.HasSuffix(h, ".googlevideo.com") }

var (
	uriAttr    = regexp.MustCompile(`URI="([^"]+)"`)
	codecsAttr = regexp.MustCompile(`CODECS="([^"]+)"`)
	resAttr    = regexp.MustCompile(`RESOLUTION=\d+x(\d+)`)
)

// Codec profiles in fallback order. VP9 profile 2 is the 10-bit HDR encode and
// profile 0 the SDR one; H.264 stops at 1080p.
var codecFallbacks = map[string][]string{
	"hdr": {"vp09.02", "vp09.00", "avc1"},
	"vp9": {"vp09.00", "avc1"},
	"av1": {"av01", "vp09.00", "avc1"},
	"avc": {"avc1"},
}

// rewriteMaster keeps the variants of one codec family up to maxHeight, so hls.js
// never switches codec mid-stream, and points every playlist URI at the proxy.
func rewriteMaster(body, profile string, maxHeight int, audio string) string {
	attempts, ok := codecFallbacks[profile]
	if !ok {
		attempts = codecFallbacks["avc"]
	}
	lang, muxed := muxedAudio(body, audio)
	main := mainAudioCodec(body)
	keep := func(line string) bool {
		if main != "" && audioCodecOf(line) != "" && audioCodecOf(line) != main {
			return false
		}
		if !muxed {
			return true
		}
		l, _ := variantAudio(line)
		return l == lang
	}
	for _, attempt := range append(attempts, "") {
		out, n := filterMaster(body, attempt, maxHeight, keep)
		if n > 0 {
			return out
		}
	}
	out, _ := filterMaster(body, "", 0, keep)
	return out
}

// audioCodecOf is the audio codec muxed into a variant, empty when its audio is
// a separate rendition.
func audioCodecOf(line string) string {
	m := codecsAttr.FindStringSubmatch(line)
	if m == nil {
		return ""
	}
	for _, c := range strings.Split(m[1], ",") {
		if c = strings.TrimSpace(c); strings.HasPrefix(c, "mp4a") {
			return c
		}
	}
	return ""
}

// mainAudioCodec is the audio codec of the highest-bandwidth muxed variant. The
// low variants carry HE-AAC and the rest AAC-LC, and a TV browser without
// SourceBuffer.changeType fails when a quality switch changes it.
func mainAudioCodec(body string) string {
	codec, best := "", -1
	for _, line := range strings.Split(body, "\n") {
		if !strings.HasPrefix(line, "#EXT-X-STREAM-INF:") {
			continue
		}
		c := audioCodecOf(line)
		bw := bandwidthAttr.FindStringSubmatch(line)
		if c == "" || bw == nil {
			continue
		}
		if n, _ := strconv.Atoi(bw[1]); n > best {
			codec, best = c, n
		}
	}
	return codec
}

var (
	audioIDAttr = regexp.MustCompile(`YT-EXT-AUDIO-CONTENT-ID="([^".]+)`)
	xtagsAttr   = regexp.MustCompile(`YT-EXT-XTAGS="([^"]+)"`)
)

// variantAudio is the language baked into a variant, and whether it is the
// original track rather than a dub.
func variantAudio(line string) (string, bool) {
	m := audioIDAttr.FindStringSubmatch(line)
	if m == nil {
		return "", false
	}
	original := false
	if x := xtagsAttr.FindStringSubmatch(line); x != nil {
		tags, _ := base64.RawStdEncoding.DecodeString(strings.TrimRight(x[1], "="))
		original = bytes.Contains(tags, []byte("original"))
	}
	return m[1], original
}

// AudioLang is one language a muxed manifest carries.
type AudioLang struct {
	Lang     string `json:"lang"`
	Name     string `json:"name"`
	Original bool   `json:"original"`
	Dubbed   bool   `json:"dubbed"`
}

// TV browsers predate Intl.DisplayNames, so the server names the languages.
var languageNames = map[string]string{
	"ar": "Arabic", "bg": "Bulgarian", "cs": "Czech", "de": "German", "el": "Greek", "en": "English",
	"es": "Spanish", "fr": "French", "hi": "Hindi", "id": "Indonesian", "it": "Italian", "ja": "Japanese",
	"ko": "Korean", "nl": "Dutch", "pl": "Polish", "pt": "Portuguese", "ro": "Romanian", "ru": "Russian",
	"sv": "Swedish", "th": "Thai", "tr": "Turkish", "uk": "Ukrainian", "vi": "Vietnamese", "zh": "Chinese",
}

func languageName(lang string) string {
	if n := languageNames[strings.ToLower(strings.SplitN(lang, "-", 2)[0])]; n != "" {
		return n
	}
	return lang
}

// muxedLanguages lists each language once, the original first.
func muxedLanguages(body string) []AudioLang {
	seen := map[string]bool{}
	out := []AudioLang{}
	for _, line := range strings.Split(body, "\n") {
		if !strings.HasPrefix(line, "#EXT-X-STREAM-INF:") {
			continue
		}
		l, orig := variantAudio(line)
		if l == "" || seen[l] {
			continue
		}
		seen[l] = true
		dubbed := false
		if x := xtagsAttr.FindStringSubmatch(line); x != nil {
			tags, _ := base64.RawStdEncoding.DecodeString(strings.TrimRight(x[1], "="))
			dubbed = bytes.Contains(tags, []byte("dubbed"))
		}
		a := AudioLang{Lang: l, Name: languageName(l), Original: orig, Dubbed: dubbed}
		if orig {
			out = append([]AudioLang{a}, out...)
		} else {
			out = append(out, a)
		}
	}
	return out
}

// muxedAudio picks one language when the manifest repeats every quality per
// audio track with the audio baked in: left mixed, the player switches between
// languages as it switches quality. The preferred language wins, then the
// original track.
func muxedAudio(body, pref string) (string, bool) {
	var langs []string
	original := ""
	for _, line := range strings.Split(body, "\n") {
		if !strings.HasPrefix(line, "#EXT-X-STREAM-INF:") {
			continue
		}
		l, orig := variantAudio(line)
		if l == "" {
			continue
		}
		langs = append(langs, l)
		if orig && original == "" {
			original = l
		}
	}
	if len(langs) == 0 {
		return "", false
	}
	if pref != "" {
		for _, l := range langs {
			if strings.EqualFold(l, pref) || strings.HasPrefix(strings.ToLower(l), strings.ToLower(pref)+"-") {
				return l, true
			}
		}
	}
	if original != "" {
		return original, true
	}
	return langs[0], true
}

// The manifest's own subtitle renditions point at hosts the proxy refuses;
// captions are served by /api/captions instead.
var subtitlesAttr = regexp.MustCompile(`,SUBTITLES="[^"]*"`)

var (
	defaultAttr   = regexp.MustCompile(`DEFAULT=(YES|NO)`)
	frameRateAttr = regexp.MustCompile(`FRAME-RATE=([\d.]+)`)
	bandwidthAttr = regexp.MustCompile(`BANDWIDTH=(\d+)`)
)

// Variant is one quality in the master playlist, named by the codec profile
// the player asks for to get it.
type Variant struct {
	Profile   string  `json:"profile"`
	Height    int     `json:"height"`
	FPS       float64 `json:"fps"`
	Bandwidth int     `json:"bandwidth"`
}

func profileOf(codecs string) string {
	switch {
	case strings.HasPrefix(codecs, "vp09.02"):
		return "hdr"
	case strings.HasPrefix(codecs, "vp09"):
		return "vp9"
	case strings.HasPrefix(codecs, "av01"):
		return "av1"
	default:
		return "avc"
	}
}

// listVariants is every quality YouTube offers, across codec families, one
// entry per profile, height and frame rate.
func listVariants(body string) []Variant {
	seen := map[string]bool{}
	out := []Variant{}
	for _, line := range strings.Split(body, "\n") {
		if !strings.HasPrefix(line, "#EXT-X-STREAM-INF:") {
			continue
		}
		c := codecsAttr.FindStringSubmatch(line)
		r := resAttr.FindStringSubmatch(line)
		if c == nil || r == nil {
			continue
		}
		v := Variant{Profile: profileOf(c[1])}
		v.Height, _ = strconv.Atoi(r[1])
		if m := frameRateAttr.FindStringSubmatch(line); m != nil {
			v.FPS, _ = strconv.ParseFloat(m[1], 64)
		}
		if m := bandwidthAttr.FindStringSubmatch(line); m != nil {
			v.Bandwidth, _ = strconv.Atoi(m[1])
		}
		key := fmt.Sprintf("%s/%d/%.0f", v.Profile, v.Height, v.FPS)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, v)
	}
	return out
}

// YouTube flags no audio rendition as default on dubbed videos, so players pick
// the first language listed; the original track is marked default instead.
func audioDefault(line string, hasOriginal bool) string {
	if !hasOriginal || !strings.Contains(line, "TYPE=AUDIO") {
		return line
	}
	want := "DEFAULT=NO"
	if strings.Contains(strings.ToLower(line), "original\"") {
		want = "DEFAULT=YES"
	}
	return defaultAttr.ReplaceAllString(line, want)
}

func filterMaster(body, codec string, maxHeight int, keep func(string) bool) (string, int) {
	var b strings.Builder
	kept := 0
	hasOriginal := strings.Contains(strings.ToLower(body), "original\",")
	lines := strings.Split(body, "\n")
	for i := 0; i < len(lines); i++ {
		line := strings.TrimRight(lines[i], "\r")
		switch {
		case strings.HasPrefix(line, "#EXT-X-STREAM-INF:"):
			next := ""
			if i+1 < len(lines) {
				next = strings.TrimSpace(lines[i+1])
				i++
			}
			if !variantMatches(line, codec, maxHeight) || !keep(line) || next == "" {
				continue
			}
			kept++
			b.WriteString(subtitlesAttr.ReplaceAllString(line, "") + "\n")
			b.WriteString("/api/hls/p?u=" + encodeURL(next) + "\n")
		case strings.HasPrefix(line, "#EXT-X-MEDIA:") && strings.Contains(line, "TYPE=SUBTITLES"):
		case strings.HasPrefix(line, "#EXT-X-MEDIA:"):
			line = audioDefault(line, hasOriginal)
			b.WriteString(uriAttr.ReplaceAllStringFunc(line, func(m string) string {
				return `URI="/api/hls/p?u=` + encodeURL(uriAttr.FindStringSubmatch(m)[1]) + `"`
			}) + "\n")
		default:
			b.WriteString(line + "\n")
		}
	}
	return b.String(), kept
}

func variantMatches(line, codec string, maxHeight int) bool {
	if codec != "" {
		m := codecsAttr.FindStringSubmatch(line)
		if m == nil || !strings.HasPrefix(m[1], codec) {
			return false
		}
	}
	if maxHeight > 0 {
		if m := resAttr.FindStringSubmatch(line); m != nil {
			if h, _ := strconv.Atoi(m[1]); h > maxHeight {
				return false
			}
		}
	}
	return true
}

func rewriteMedia(body string, base *url.URL) string {
	var b strings.Builder
	sc := bufio.NewScanner(strings.NewReader(body))
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		switch {
		case line == "":
		case strings.HasPrefix(line, "#EXT-X-MAP:"):
			b.WriteString(uriAttr.ReplaceAllStringFunc(line, func(m string) string {
				return `URI="/api/hls/s?u=` + encodeURL(resolve(base, uriAttr.FindStringSubmatch(m)[1])) + `"`
			}) + "\n")
		case strings.HasPrefix(line, "#"):
			b.WriteString(line + "\n")
		default:
			b.WriteString("/api/hls/s?u=" + encodeURL(resolve(base, line)) + "\n")
		}
	}
	return b.String()
}

func resolve(base *url.URL, ref string) string {
	u, err := base.Parse(ref)
	if err != nil {
		return ref
	}
	return u.String()
}

func (s *server) fetchText(upstream string) (string, error) {
	resp, err := s.client.Get(upstream)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", &upstreamError{status: resp.StatusCode}
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	return string(b), err
}

type upstreamError struct{ status int }

func (e *upstreamError) Error() string { return fmt.Sprintf("upstream answered %d", e.status) }

var passHeaders = []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified"}

// stream copies a media response through, Range included, without buffering it.
func (s *server) stream(w http.ResponseWriter, r *http.Request, upstream string) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstream, nil)
	if err != nil {
		httpError(w, http.StatusBadRequest, err)
		return
	}
	if rg := r.Header.Get("Range"); rg != "" {
		req.Header.Set("Range", rg)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	defer resp.Body.Close()
	for _, h := range passHeaders {
		if v := resp.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(resp.StatusCode)
	buf := make([]byte, 64*1024)
	_, _ = io.CopyBuffer(w, resp.Body, buf)
}
