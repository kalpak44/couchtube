package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Music reads YouTube Music's own API anonymously: its home shelves, search,
// album, playlist and artist pages, and the radio that follows a song. Songs
// play as audio only, through /api/audio.

const (
	// yt-dlp's "web_music" client tracks this version.
	musicClientVersion = "1.20260707.12.00"
	musicUserAgent     = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

type MusicItem struct {
	Type     string  `json:"type"` // song, video, album, playlist, artist
	ID       string  `json:"id"`   // videoId for songs and videos, browseId otherwise
	Title    string  `json:"title"`
	Subtitle string  `json:"subtitle,omitempty"`
	Artist   string  `json:"artist,omitempty"`
	ArtistID string  `json:"artistId,omitempty"`
	Album    string  `json:"album,omitempty"`
	AlbumID  string  `json:"albumId,omitempty"`
	Duration float64 `json:"duration,omitempty"`
	Thumb    string  `json:"thumb,omitempty"`
}

type MusicShelf struct {
	Title string      `json:"title"`
	Items []MusicItem `json:"items"`
}

type MusicPage struct {
	Title       string       `json:"title"`
	Subtitle    string       `json:"subtitle,omitempty"`
	Description string       `json:"description,omitempty"`
	Thumb       string       `json:"thumb,omitempty"`
	Shelves     []MusicShelf `json:"shelves"`
}

func (s *server) music(endpoint string, body map[string]any) (map[string]any, error) {
	body["context"] = map[string]any{
		"client": map[string]any{"clientName": "WEB_REMIX", "clientVersion": musicClientVersion, "hl": "en", "gl": "US"},
	}
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, "https://music.youtube.com/youtubei/v1/"+endpoint+"?prettyPrint=false", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://music.youtube.com")
	req.Header.Set("Referer", "https://music.youtube.com/")
	req.Header.Set("User-Agent", musicUserAgent)
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
		return nil, fmt.Errorf("youtube music answered %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	var out map[string]any
	err = json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(&out)
	return out, err
}

// --- Parsing ---------------------------------------------------------------------------

var (
	musicThumbSize = regexp.MustCompile(`=w\d+-h\d+[^/]*$`)
	clockRe        = regexp.MustCompile(`^\d{1,2}(:\d{2}){1,2}$`)
	// Type labels, play and view counts and years read as plain runs too.
	creditNoise = regexp.MustCompile(`(?i)^(song|video|single|ep|album|episode|playlist)$|\b(plays|views|likes|subscribers|songs)\b|^\d{4}$`)
)

// bigThumb asks for a square large enough for a TV, from the small one listed.
func bigThumb(v any) string {
	u := lastThumb(find(v, "thumbnails"))
	if u == "" {
		return ""
	}
	if musicThumbSize.MatchString(u) {
		return musicThumbSize.ReplaceAllString(u, "=w544-h544-l90-rj")
	}
	// A video's own thumbnail is 4:3 with the letterbox baked in. mqdefault is
	// 16:9 and exists for every video; hq720 is sharper, but a video without it
	// gets a grey placeholder image rather than an error, so it cannot fall back.
	if m := videoThumbRe.FindStringSubmatch(u); m != nil {
		return "https://i.ytimg.com/vi/" + m[1] + "/mqdefault.jpg"
	}
	return u
}

var videoThumbRe = regexp.MustCompile(`^https://i\.ytimg\.com/vi/([A-Za-z0-9_-]{11})/`)

func runs(v any) []map[string]any {
	m, _ := v.(map[string]any)
	list, _ := m["runs"].([]any)
	out := make([]map[string]any, 0, len(list))
	for _, r := range list {
		if rm, ok := r.(map[string]any); ok {
			out = append(out, rm)
		}
	}
	return out
}

func pageType(v any) string {
	if cfg, ok := find(v, "browseEndpointContextMusicConfig").(map[string]any); ok {
		s, _ := cfg["pageType"].(string)
		return s
	}
	return ""
}

func itemTypeOf(pt string) string {
	switch pt {
	case "MUSIC_PAGE_TYPE_ALBUM", "MUSIC_PAGE_TYPE_AUDIOBOOK":
		return "album"
	case "MUSIC_PAGE_TYPE_ARTIST", "MUSIC_PAGE_TYPE_USER_CHANNEL":
		return "artist"
	case "MUSIC_PAGE_TYPE_PLAYLIST":
		return "playlist"
	}
	return ""
}

// fillCredits reads artist and album out of subtitle runs, which link to them.
func fillCredits(it *MusicItem, rs []map[string]any) {
	var plain []string
	for _, r := range rs {
		text, _ := r["text"].(string)
		ep, _ := find(r, "browseEndpoint").(map[string]any)
		if ep != nil {
			id, _ := ep["browseId"].(string)
			switch itemTypeOf(pageType(ep)) {
			case "artist":
				if it.Artist == "" {
					it.Artist, it.ArtistID = text, id
				} else {
					it.Artist += ", " + text
				}
				continue
			case "album":
				it.Album, it.AlbumID = text, id
				continue
			}
		}
		t := strings.TrimSpace(text)
		switch {
		case t == "" || t == "•" || t == "," || t == "&":
		case clockRe.MatchString(t):
			if it.Duration == 0 {
				it.Duration = parseClock(t)
			}
		default:
			plain = append(plain, t)
		}
	}
	if it.Artist == "" && (it.Type == "song" || it.Type == "video") {
		// An unlinked artist: the first run that is not a label or a count.
		for _, p := range plain {
			if !creditNoise.MatchString(p) {
				it.Artist = p
				break
			}
		}
	}
}

func joinRuns(rs []map[string]any) string {
	var b strings.Builder
	for _, r := range rs {
		t, _ := r["text"].(string)
		b.WriteString(t)
	}
	return b.String()
}

func fromTwoRow(r map[string]any) *MusicItem {
	it := &MusicItem{Title: textOf(r["title"]), Subtitle: textOf(r["subtitle"]), Thumb: bigThumb(r["thumbnailRenderer"])}
	nav, _ := r["navigationEndpoint"].(map[string]any)
	if w, ok := nav["watchEndpoint"].(map[string]any); ok {
		it.ID, _ = w["videoId"].(string)
		it.Type = "song"
		if mvt, ok := find(w, "musicVideoType").(string); ok && mvt != "MUSIC_VIDEO_TYPE_ATV" {
			it.Type = "video"
		}
	} else if b, ok := nav["browseEndpoint"].(map[string]any); ok {
		it.ID, _ = b["browseId"].(string)
		it.Type = itemTypeOf(pageType(b))
	}
	if it.ID == "" || it.Type == "" {
		return nil
	}
	fillCredits(it, runs(r["subtitle"]))
	return it
}

func fromResponsive(r map[string]any) *MusicItem {
	cols, _ := r["flexColumns"].([]any)
	col := func(i int) []map[string]any {
		if i >= len(cols) {
			return nil
		}
		return runs(find(cols[i], "text"))
	}
	it := &MusicItem{Title: joinRuns(col(0)), Thumb: bigThumb(r["thumbnail"])}
	if pid, ok := r["playlistItemData"].(map[string]any); ok {
		it.ID, _ = pid["videoId"].(string)
	}
	if it.ID == "" {
		if w, ok := find(col(0), "watchEndpoint").(map[string]any); ok {
			it.ID, _ = w["videoId"].(string)
		}
	}
	if it.ID != "" {
		it.Type = "song"
		if mvt, ok := find(r, "musicVideoType").(string); ok && mvt != "MUSIC_VIDEO_TYPE_ATV" {
			it.Type = "video"
		}
	} else if nav, ok := r["navigationEndpoint"].(map[string]any); ok {
		if b, ok := nav["browseEndpoint"].(map[string]any); ok {
			it.ID, _ = b["browseId"].(string)
			it.Type = itemTypeOf(pageType(b))
		}
	}
	if it.ID == "" || it.Type == "" {
		return nil
	}
	var sub []map[string]any
	for i := 1; i < len(cols); i++ {
		sub = append(sub, col(i)...)
	}
	it.Subtitle = strings.Trim(strings.TrimSpace(joinRuns(sub)), "• ")
	fillCredits(it, sub)
	if fixed, ok := r["fixedColumns"].([]any); ok && len(fixed) > 0 {
		it.Duration = parseClock(textOf(find(fixed[0], "text")))
	}
	return it
}

func fromPanelVideo(r map[string]any) *MusicItem {
	id, _ := r["videoId"].(string)
	if id == "" {
		return nil
	}
	it := &MusicItem{Type: "song", ID: id, Title: textOf(r["title"]), Thumb: bigThumb(r)}
	if mvt, ok := find(r, "musicVideoType").(string); ok && mvt != "MUSIC_VIDEO_TYPE_ATV" {
		it.Type = "video"
	}
	it.Duration = parseClock(textOf(r["lengthText"]))
	fillCredits(it, runs(r["longBylineText"]))
	it.Subtitle = textOf(r["shortBylineText"])
	return it
}

// collectMusic gathers items under a node in document order.
func collectMusic(v any, out *[]MusicItem, seen map[string]bool) {
	switch t := v.(type) {
	case []any:
		for _, c := range t {
			collectMusic(c, out, seen)
		}
	case map[string]any:
		for key, child := range t {
			m, ok := child.(map[string]any)
			var it *MusicItem
			if ok {
				switch key {
				case "musicTwoRowItemRenderer":
					it = fromTwoRow(m)
				case "musicResponsiveListItemRenderer":
					it = fromResponsive(m)
				case "playlistPanelVideoRenderer":
					it = fromPanelVideo(m)
				}
			}
			if it != nil {
				if !seen[it.Type+it.ID] {
					seen[it.Type+it.ID] = true
					*out = append(*out, *it)
				}
				continue
			}
			collectMusic(child, out, seen)
		}
	}
}

// collectShelves finds every titled shelf in document order.
func collectShelves(v any, out *[]MusicShelf) {
	switch t := v.(type) {
	case []any:
		for _, c := range t {
			collectShelves(c, out)
		}
	case map[string]any:
		for key, child := range t {
			m, ok := child.(map[string]any)
			if !ok {
				collectShelves(child, out)
				continue
			}
			var title string
			var contents any
			switch key {
			case "musicCarouselShelfRenderer":
				title = textOf(find(m["header"], "title"))
				contents = m["contents"]
			case "musicShelfRenderer", "musicPlaylistShelfRenderer":
				title = textOf(m["title"])
				contents = m["contents"]
			case "musicCardShelfRenderer":
				// The top search result: one item, its own shelf.
				title = "Top result"
				contents = []any{map[string]any{"musicTwoRowItemRenderer": map[string]any{
					"title": m["title"], "subtitle": m["subtitle"], "thumbnailRenderer": m["thumbnail"],
					"navigationEndpoint": find(m["title"], "navigationEndpoint"),
				}}}
			case "gridRenderer":
				title = textOf(find(m["header"], "title"))
				contents = m["items"]
			default:
				collectShelves(child, out)
				continue
			}
			items := []MusicItem{}
			collectMusic(contents, &items, map[string]bool{})
			if len(items) > 0 {
				*out = append(*out, MusicShelf{Title: title, Items: items})
			}
		}
	}
}

func shelvesOf(resp map[string]any) []MusicShelf {
	out := []MusicShelf{}
	collectShelves(resp, &out)
	return out
}

// --- Endpoints -------------------------------------------------------------------------

// musicHomePages make up the Music home: the personalised-looking home shelves,
// then the charts and new releases, which the home's own paging does not reach.
var musicHomePages = []string{"FEmusic_home", "FEmusic_charts", "FEmusic_new_releases"}

func (s *server) handleMusicHome(w http.ResponseWriter, r *http.Request) {
	page, err := s.musicPages.get("home", fixed[*MusicPage](30*time.Minute), func() (*MusicPage, error) {
		results := make([][]MusicShelf, len(musicHomePages))
		errs := make([]error, len(musicHomePages))
		var wg sync.WaitGroup
		for i, id := range musicHomePages {
			wg.Add(1)
			go func(i int, id string) {
				defer wg.Done()
				resp, err := s.music("browse", map[string]any{"browseId": id})
				if err != nil {
					errs[i] = err
					return
				}
				results[i] = shelvesOf(resp)
			}(i, id)
		}
		wg.Wait()
		p := &MusicPage{Title: "Music", Shelves: []MusicShelf{}}
		seen := map[string]bool{}
		for _, shelves := range results {
			for _, sh := range shelves {
				if sh.Title == "" || seen[sh.Title] {
					continue
				}
				seen[sh.Title] = true
				p.Shelves = append(p.Shelves, sh)
			}
		}
		if len(p.Shelves) == 0 {
			return nil, errors.Join(errs...)
		}
		return p, nil
	})
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, page)
}

var searchGroups = []struct{ kind, title string }{
	{"song", "Songs"}, {"video", "Videos"}, {"album", "Albums"}, {"artist", "Artists"}, {"playlist", "Playlists"},
}

// searchShelves groups YouTube Music's flat result list by kind, behind the
// top result it picks itself.
func searchShelves(resp map[string]any) []MusicShelf {
	out := []MusicShelf{}
	seen := map[string]bool{}
	if card, ok := find(resp, "musicCardShelfRenderer").(map[string]any); ok {
		top := fromTwoRow(map[string]any{
			"title": card["title"], "subtitle": card["subtitle"], "thumbnailRenderer": card["thumbnail"],
			"navigationEndpoint": find(card["title"], "navigationEndpoint"),
		})
		if top != nil {
			seen[top.Type+top.ID] = true
			out = append(out, MusicShelf{Title: "Top result", Items: []MusicItem{*top}})
		}
	}
	all := []MusicItem{}
	collectMusic(resp, &all, seen)
	// Songs listed under an artist card leave the artist implied.
	if len(out) > 0 && out[0].Items[0].Type == "artist" {
		top := out[0].Items[0]
		for i := range all {
			if all[i].Artist == "" && (all[i].Type == "song" || all[i].Type == "video") {
				all[i].Artist, all[i].ArtistID = top.Title, top.ID
			}
		}
	}
	for _, g := range searchGroups {
		items := []MusicItem{}
		for _, it := range all {
			if it.Type == g.kind {
				items = append(items, it)
			}
		}
		if len(items) > 0 {
			out = append(out, MusicShelf{Title: g.title, Items: items})
		}
	}
	return out
}

func (s *server) handleMusicSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" || len(q) > 200 {
		httpError(w, http.StatusBadRequest, errors.New("missing query"))
		return
	}
	page, err := s.musicPages.get("search:"+q, fixed[*MusicPage](15*time.Minute), func() (*MusicPage, error) {
		resp, err := s.music("search", map[string]any{"query": q})
		if err != nil {
			return nil, err
		}
		return &MusicPage{Title: q, Shelves: searchShelves(resp)}, nil
	})
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, page)
}

var musicBrowseRe = regexp.MustCompile(`^(MPRE|VL|UC|OLAK|RD|PL|FE|LM|LL|WL)[A-Za-z0-9_-]{0,120}$`)

// handleMusicBrowse opens an album, a playlist or an artist page.
func (s *server) handleMusicBrowse(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !musicBrowseRe.MatchString(id) {
		httpError(w, http.StatusBadRequest, errors.New("bad browse id"))
		return
	}
	if strings.HasPrefix(id, "PL") || strings.HasPrefix(id, "RD") || strings.HasPrefix(id, "OLAK") || id == "LM" || id == "LL" || id == "WL" {
		id = "VL" + id
	}
	// Liked music and the account's own playlists are private; signed in, they
	// open through the account, and anything YouTube Music cannot read falls
	// back to it too.
	if s.account.signedIn() && privateIDs[id] {
		if p, err := s.privatePlaylist(id); err == nil {
			writeJSON(w, p)
			return
		}
	}
	page, err := s.musicPages.get("browse:"+id, fixed[*MusicPage](30*time.Minute), func() (*MusicPage, error) {
		resp, err := s.music("browse", map[string]any{"browseId": id})
		if err != nil {
			return nil, err
		}
		p := &MusicPage{Shelves: shelvesOf(resp)}
		// Albums and playlists put their header in one of several renderers.
		for _, key := range []string{"musicResponsiveHeaderRenderer", "musicDetailHeaderRenderer", "musicImmersiveHeaderRenderer", "musicVisualHeaderRenderer", "musicEditablePlaylistDetailHeaderRenderer"} {
			if h, ok := find(resp, key).(map[string]any); ok {
				p.Title = textOf(h["title"])
				p.Subtitle = first(textOf(h["straplineTextOne"]), textOf(h["subtitle"]))
				if sub := textOf(h["secondSubtitle"]); sub != "" {
					p.Subtitle = strings.Trim(p.Subtitle+" • "+sub, " •")
				}
				p.Description = textOf(find(h["description"], "description"))
				if p.Description == "" {
					p.Description = textOf(h["description"])
				}
				p.Thumb = bigThumb(h)
				break
			}
		}
		// A track list arrives without a title of its own.
		for i := range p.Shelves {
			if p.Shelves[i].Title == "" {
				p.Shelves[i].Title = "Songs"
			}
		}
		return p, nil
	})
	if (err != nil || !hasItems(page)) && s.account.signedIn() && strings.HasPrefix(id, "VL") {
		if p, perr := s.privatePlaylist(id); perr == nil {
			writeJSON(w, p)
			return
		}
	}
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, page)
}

// privateIDs are the playlists only the account itself can read.
var privateIDs = map[string]bool{"VLLM": true, "VLLL": true, "VLWL": true, "VLSE": true}

func hasItems(p *MusicPage) bool {
	if p == nil {
		return false
	}
	for _, sh := range p.Shelves {
		if len(sh.Items) > 0 {
			return true
		}
	}
	return false
}

// handleMusicRadio is what plays after a song: the playlist it came from, or
// YouTube Music's radio of similar songs.
func (s *server) handleMusicRadio(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !videoIDRe.MatchString(id) {
		httpError(w, http.StatusBadRequest, errors.New("bad video id"))
		return
	}
	list := r.URL.Query().Get("list")
	if list == "" {
		list = "RDAMVM" + id
	}
	items, err := s.musicRadio.get(id+":"+list, fixed[[]MusicItem](30*time.Minute), func() ([]MusicItem, error) {
		resp, err := s.music("next", map[string]any{"videoId": id, "playlistId": list, "isAudioOnly": true})
		if err != nil {
			return nil, err
		}
		items := []MusicItem{}
		collectMusic(find(resp, "playlistPanelRenderer"), &items, map[string]bool{})
		return items, nil
	})
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, items)
}

// handleAudio serves one audio rendition of the video's HLS stream as its own
// playlist: the original-language AAC track at the higher bitrate. The direct
// audio file needs a token YouTube now asks of web clients; HLS does not.
func (s *server) handleAudio(w http.ResponseWriter, r *http.Request) {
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
	if !v.HLS {
		httpError(w, http.StatusNotFound, errors.New("no audio stream"))
		return
	}
	master, err := s.fetchText(v.masterURL)
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	src := pickAudio(master)
	if src == "" {
		src = pickMuxedAudio(master)
	}
	if src == "" {
		httpError(w, http.StatusNotFound, errors.New("no audio rendition"))
		return
	}
	body, err := s.fetchText(src)
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	base, _ := url.Parse(src)
	writePlaylist(w, rewriteMedia(body, base))
}

// pickAudio prefers the higher-bitrate group, then the original language.
func pickAudio(master string) string {
	best, bestScore := "", -1
	for _, line := range strings.Split(master, "\n") {
		if !strings.HasPrefix(line, "#EXT-X-MEDIA:") || !strings.Contains(line, "TYPE=AUDIO") {
			continue
		}
		m := uriAttr.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		score := 0
		if strings.Contains(line, `GROUP-ID="234"`) {
			score += 2
		}
		low := strings.ToLower(line)
		if strings.Contains(low, "original") || strings.Contains(line, "DEFAULT=YES") {
			score++
		}
		if score > bestScore {
			best, bestScore = m[1], score
		}
	}
	return best
}

// pickMuxedAudio serves a manifest with no audio renditions, where every variant
// carries its own audio: the cheapest one with full-band AAC, in the original
// language. The video it also carries is never shown.
func pickMuxedAudio(master string) string {
	lang, muxed := muxedAudio(master, "")
	lines := strings.Split(master, "\n")
	best, bestBW, bestAAC := "", 0, false
	for i := 0; i+1 < len(lines); i++ {
		line := lines[i]
		if !strings.HasPrefix(line, "#EXT-X-STREAM-INF:") {
			continue
		}
		if l, _ := variantAudio(line); muxed && l != lang {
			continue
		}
		uri := strings.TrimSpace(lines[i+1])
		c := codecsAttr.FindStringSubmatch(line)
		bw := bandwidthAttr.FindStringSubmatch(line)
		if uri == "" || c == nil || bw == nil {
			continue
		}
		n, _ := strconv.Atoi(bw[1])
		aac := strings.Contains(c[1], "mp4a.40.2")
		if best == "" || (aac && !bestAAC) || (aac == bestAAC && n < bestBW) {
			best, bestBW, bestAAC = uri, n, aac
		}
	}
	return best
}

// handleAudioFile serves one audio-only stream, opus or aac. Opus is the best
// YouTube offers without Premium and never appears in the HLS manifests.
func (s *server) handleAudioFile(w http.ResponseWriter, r *http.Request) {
	id, codec := r.PathValue("id"), r.PathValue("codec")
	if !videoIDRe.MatchString(id) || (codec != "opus" && codec != "aac") {
		httpError(w, http.StatusBadRequest, errors.New("bad audio request"))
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
	src := v.audioURLs[codec]
	if src == "" {
		httpError(w, http.StatusNotFound, errors.New("no "+codec+" stream"))
		return
	}
	s.stream(w, r, src)
}
