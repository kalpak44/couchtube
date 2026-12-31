package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const pageSize = 30

type server struct {
	cfg    config
	store  *store
	yt     *ytdlp
	client *http.Client

	videos   *cache[*Video]
	lists    *cache[*flatPlaylist]
	sponsors *cache[[]Segment]
	feeds    *cache[[]Item]
	cast     *caster
	account  *account
	// tvScripts and solver serve the TV path, which tv.go describes.
	tvScripts *tvScripts
	solver    *nSolver

	musicPages   *cache[*MusicPage]
	musicRadio   *cache[[]MusicItem]
	musicLibrary *cache[[]MusicShelf]
}

type channelPage struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Avatar      string `json:"avatar"`
	Banner      string `json:"banner"`
	Subscribers int64  `json:"subscribers"`
	Description string `json:"description"`
	Items       []Item `json:"items"`
	More        bool   `json:"more"`
}

func newServer(cfg config, st *store, yt *ytdlp) *server {
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		MaxIdleConns:          64,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 20 * time.Second,
		ForceAttemptHTTP2:     true,
	}
	s := &server{
		cfg:      cfg,
		store:    st,
		yt:       yt,
		client:   &http.Client{Transport: transport},
		videos:   newCache[*Video](200),
		lists:    newCache[*flatPlaylist](200),
		sponsors: newCache[[]Segment](500),
		feeds:    newCache[[]Item](500),

		musicPages:   newCache[*MusicPage](300),
		musicRadio:   newCache[[]MusicItem](300),
		musicLibrary: newCache[[]MusicShelf](4),
	}
	s.cast = newCaster(cfg.castName, cfg.dataDir, s.client)
	s.account = newAccount(cfg.dataDir, s.client)
	s.tvScripts = &tvScripts{client: s.client}
	s.solver = newNSolver(cfg.ytdlp)
	s.account.browser = yt.webSession
	return s
}

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("ok")) })

	mux.HandleFunc("GET /api/search", s.handleSearch)
	mux.HandleFunc("GET /api/suggest", s.handleSuggest)
	mux.HandleFunc("GET /api/channel/{id}", s.handleChannel)
	mux.HandleFunc("GET /api/video/{id}", s.handleVideo)
	mux.HandleFunc("GET /api/sponsorblock/{id}", s.handleSponsor)
	mux.HandleFunc("GET /api/captions/{id}", s.handleCaptions)
	mux.HandleFunc("GET /api/feed", s.handleFeed)

	mux.HandleFunc("GET /api/hls/{id}/master.m3u8", s.handleMaster)
	mux.HandleFunc("GET /api/dash/{id}/manifest.mpd", s.handleDash)
	mux.HandleFunc("GET /api/hls/{id}/variants", s.handleVariants)
	mux.HandleFunc("GET /api/hls/{id}/languages", s.handleLanguages)
	mux.HandleFunc("GET /api/hls/p", s.handlePlaylist)
	mux.HandleFunc("GET /api/hls/s", s.handleSegment)
	mux.HandleFunc("GET /api/stream/{id}", s.handleProgressive)
	mux.HandleFunc("GET /api/audio/{id}/index.m3u8", s.handleAudio)
	mux.HandleFunc("GET /api/audio/{id}/{codec}", s.handleAudioFile)

	mux.HandleFunc("GET /api/music/home", s.handleMusicHome)
	mux.HandleFunc("GET /api/music/library", s.handleMusicLibrary)
	mux.HandleFunc("GET /api/music/search", s.handleMusicSearch)
	mux.HandleFunc("GET /api/music/browse/{id}", s.handleMusicBrowse)
	mux.HandleFunc("GET /api/music/radio/{id}", s.handleMusicRadio)

	mux.HandleFunc("GET /api/subscriptions", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.store.subs()) })
	mux.HandleFunc("POST /api/subscriptions", s.handleSubscribe)
	mux.HandleFunc("DELETE /api/subscriptions/{id}", s.handleUnsubscribe)
	mux.HandleFunc("GET /api/history", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.store.history()) })
	mux.HandleFunc("POST /api/history", s.handleProgress)
	mux.HandleFunc("DELETE /api/history", s.handleForget)
	mux.HandleFunc("DELETE /api/history/{id}", s.handleForget)
	mux.HandleFunc("GET /api/searches", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.store.searches()) })
	mux.HandleFunc("GET /api/settings", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.store.settings()) })
	mux.HandleFunc("PUT /api/settings", s.handleSettings)

	mux.HandleFunc("GET /api/account", func(w http.ResponseWriter, r *http.Request) {
		st := s.account.status()
		st["cookies"] = s.yt.hasCookies()
		st["cookiesExpired"] = s.yt.hasCookies() && !s.yt.cookiesSignedIn()
		writeJSON(w, st)
	})
	mux.HandleFunc("PUT /api/account/cookies", s.handleCookies)
	mux.HandleFunc("DELETE /api/account/cookies", func(w http.ResponseWriter, r *http.Request) {
		s.yt.clearCookies()
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /api/account/signin", s.handleSignIn)
	mux.HandleFunc("GET /api/account/feed/{feed}", s.handleAccountFeed)
	mux.HandleFunc("GET /api/account/channels", s.handleAccountChannels)
	mux.HandleFunc("GET /api/account/subscribed", s.handleAccountSubscribed)
	mux.HandleFunc("POST /api/account/subscribe", s.handleAccountSubscribe)
	mux.HandleFunc("POST /api/account/watch", s.handleAccountWatch)
	mux.HandleFunc("DELETE /api/account", func(w http.ResponseWriter, r *http.Request) {
		s.account.signOut()
		w.WriteHeader(http.StatusNoContent)
	})

	// The TV's console is out of reach, so its player reports fatal errors here.
	mux.HandleFunc("POST /api/log", func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(io.LimitReader(r.Body, 512))
		log.Printf("client: %q", b)
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("GET /api/cast/code", s.handleCastCode)
	mux.HandleFunc("GET /api/cast/events", s.handleCastEvents)
	mux.HandleFunc("POST /api/cast/state", s.handleCastState)

	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		httpError(w, http.StatusNotFound, errors.New("not found"))
	})
	mux.Handle("/", s.static())
	return logRequests(mux)
}

// --- Browsing --------------------------------------------------------------------------

var (
	videoIDRe   = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	channelIDRe = regexp.MustCompile(`^(UC[A-Za-z0-9_-]{22}|@[\p{L}\p{N}._-]{1,100})$`)
)

func page(r *http.Request) int {
	p, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if p < 0 || p > 20 {
		return 0
	}
	return p
}

func (s *server) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" || len(q) > 200 {
		httpError(w, http.StatusBadRequest, errors.New("missing query"))
		return
	}
	p := page(r)
	lang := r.URL.Query().Get("lang")
	if _, ok := titleScripts[lang]; lang != "" && !ok {
		httpError(w, http.StatusBadRequest, errors.New("unknown language"))
		return
	}
	// The language filter drops results, so a filtered page asks for twice as many.
	n := pageSize
	if lang != "" {
		n *= 2
	}
	start, end := p*n+1, (p+1)*n
	prefix := "ytsearch"
	if r.URL.Query().Get("sort") == "date" {
		prefix = "ytsearchdate"
	}
	key := fmt.Sprintf("%s:%d:%s:%s", prefix, p, lang, q)
	list, err := s.lists.get(key, fixed[*flatPlaylist](15*time.Minute), func() (*flatPlaylist, error) {
		return s.yt.flatLang(fmt.Sprintf("%s%d:%s", prefix, end, q), start, end, lang)
	})
	if err != nil {
		ytFail(w, err)
		return
	}
	if r.URL.Query().Get("record") == "1" && p == 0 {
		_ = s.store.addSearch(q)
	}
	items := filterLanguage(list.items("", ""), lang)
	writeJSON(w, map[string]any{"items": items, "more": len(list.Entries) >= n})
}

func (s *server) handleSuggest(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, []string{})
		return
	}
	out, err := s.suggestions(q)
	if err != nil {
		writeJSON(w, []string{})
		return
	}
	writeJSON(w, out)
}

func (s *server) handleChannel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !channelIDRe.MatchString(id) {
		httpError(w, http.StatusBadRequest, errors.New("bad channel id"))
		return
	}
	tab := r.URL.Query().Get("tab")
	if tab != "streams" {
		tab = "videos"
	}
	base := "https://www.youtube.com/channel/" + id
	if strings.HasPrefix(id, "@") {
		base = "https://www.youtube.com/" + id
	}
	p := page(r)
	key := fmt.Sprintf("channel:%s:%s:%d", id, tab, p)
	list, err := s.lists.get(key, fixed[*flatPlaylist](10*time.Minute), func() (*flatPlaylist, error) {
		return s.yt.flat(base+"/"+tab, p*pageSize+1, (p+1)*pageSize)
	})
	if err != nil {
		ytFail(w, err)
		return
	}
	out := channelPage{
		ID:          first(list.ChannelID, id),
		Name:        list.Channel,
		Subscribers: int64(list.Followers),
		Description: list.Description,
		Items:       list.items(list.Channel, first(list.ChannelID, id)),
		More:        len(list.Entries) >= pageSize,
	}
	for _, t := range list.Thumbnails {
		switch t.ID {
		case "avatar_uncropped":
			out.Avatar = resizeArt(t.URL, "=s240")
		case "banner_uncropped":
			out.Banner = resizeArt(t.URL, "=w1920")
		}
	}
	writeJSON(w, out)
}

// resizeArt asks for a TV-sized image; "=s0" is the full-size original, which
// can be several megabytes for a banner.
func resizeArt(u, size string) string {
	if i := strings.LastIndex(u, "="); i > strings.LastIndex(u, "/") {
		return u[:i] + size
	}
	return u
}

func (s *server) video(id string, refresh bool) (*Video, error) {
	if refresh {
		s.videos.del(id)
	}
	return s.videos.get(id, func(v *Video) time.Duration { return time.Until(v.expires) }, func() (*Video, error) {
		v, err := s.tvVideo(id)
		if err != nil {
			logTVFallback(id, err)
			v, err = s.yt.video(id)
		}
		if err == nil && v.availableAt.After(time.Now()) {
			v.AvailableAt = v.availableAt.Unix()
		}
		return v, err
	})
}

func (s *server) handleVideo(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !videoIDRe.MatchString(id) {
		httpError(w, http.StatusBadRequest, errors.New("bad video id"))
		return
	}
	v, err := s.video(id, r.URL.Query().Get("refresh") == "1")
	if err != nil {
		ytFail(w, err)
		return
	}
	writeJSON(w, struct {
		*Video
		Position float64 `json:"position"`
	}{v, s.store.position(id)})
}

func (s *server) handleSponsor(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !videoIDRe.MatchString(id) {
		httpError(w, http.StatusBadRequest, errors.New("bad video id"))
		return
	}
	segs, err := s.sponsors.get(id, fixed[[]Segment](time.Hour), func() ([]Segment, error) { return s.sponsorSegments(id) })
	if err != nil {
		// Playback must not depend on SponsorBlock being up.
		writeJSON(w, []Segment{})
		return
	}
	writeJSON(w, segs)
}

func (s *server) handleCaptions(w http.ResponseWriter, r *http.Request) {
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
	src, ok := v.subs[captionKey(r.URL.Query().Get("lang"), r.URL.Query().Get("auto") == "1")]
	if !ok {
		httpError(w, http.StatusNotFound, errors.New("no such caption track"))
		return
	}
	u, err := url.Parse(src)
	if err != nil || !strings.HasSuffix(u.Hostname(), "youtube.com") {
		httpError(w, http.StatusBadGateway, errors.New("unexpected caption host"))
		return
	}
	body, err := s.fetchText(src)
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	w.Header().Set("Content-Type", "text/vtt; charset=utf-8")
	_, _ = w.Write([]byte(body))
}

func (s *server) handleFeed(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.subscriptionFeed())
}

var accountFeeds = map[string]string{"history": "FEhistory", "subscriptions": "FEsubscriptions"}

// handleAccountFeed pages through the account's history or subscription
// videos; ?c= carries the continuation for the next page.
func (s *server) handleAccountFeed(w http.ResponseWriter, r *http.Request) {
	browseID, ok := accountFeeds[r.PathValue("feed")]
	if !ok {
		httpError(w, http.StatusNotFound, errors.New("no such feed"))
		return
	}
	items, next, err := s.account.accountFeed(browseID, r.URL.Query().Get("c"))
	if accountFail(w, err) {
		return
	}
	writeJSON(w, map[string]any{"items": items, "next": next})
}

func (s *server) handleAccountChannels(w http.ResponseWriter, r *http.Request) {
	chans, next, err := s.account.accountChannels(r.URL.Query().Get("c"))
	if accountFail(w, err) {
		return
	}
	writeJSON(w, map[string]any{"channels": chans, "next": next})
}

func (s *server) handleAccountSubscribed(w http.ResponseWriter, r *http.Request) {
	ids, err := s.account.subscribedIDs()
	if accountFail(w, err) {
		return
	}
	writeJSON(w, map[string]any{"ids": ids})
}

func (s *server) handleAccountSubscribe(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
		On bool   `json:"on"`
	}
	if err := readJSON(r, &body); err != nil || !strings.HasPrefix(body.ID, "UC") || !channelIDRe.MatchString(body.ID) {
		httpError(w, http.StatusBadRequest, errors.New("bad channel"))
		return
	}
	if accountFail(w, s.account.setSubscribed(body.ID, body.On)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func accountFail(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, errSignedOut) {
		httpError(w, http.StatusUnauthorized, err)
	} else {
		log.Printf("account: %v", err)
		httpError(w, http.StatusBadGateway, err)
	}
	return true
}

// handleAccountWatch reports playback to YouTube in the background; the TV
// must never wait on it, and a signed-out server has nothing to report.
func (s *server) handleAccountWatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID       string  `json:"id"`
		Position float64 `json:"position"`
		Duration float64 `json:"duration"`
	}
	if err := readJSON(r, &body); err != nil || !videoIDRe.MatchString(body.ID) {
		httpError(w, http.StatusBadRequest, errors.New("bad watch report"))
		return
	}
	if s.account.signedIn() {
		go func() {
			if err := s.account.reportWatch(body.ID, body.Position, body.Duration); err != nil {
				log.Printf("account: watch %s: %v", body.ID, err)
			}
		}()
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleSignIn(w http.ResponseWriter, r *http.Request) {
	p, err := s.account.startSignIn()
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, p)
}

// handleCookies takes the body as cookies.txt; it is never served back.
func (s *server) handleCookies(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err == nil {
		err = s.yt.setCookies(b)
	}
	if err != nil {
		httpError(w, http.StatusBadRequest, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- Streams ---------------------------------------------------------------------------

func (s *server) handleMaster(w http.ResponseWriter, r *http.Request) {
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
		httpError(w, http.StatusNotFound, errors.New("no HLS stream"))
		return
	}
	body, err := s.fetchText(v.masterURL)
	if err != nil {
		// An expired manifest is refreshed once before giving up.
		if v, err = s.video(id, true); err == nil && v.HLS {
			body, err = s.fetchText(v.masterURL)
		}
		if err != nil {
			httpError(w, http.StatusBadGateway, err)
			return
		}
	}
	maxHeight, _ := strconv.Atoi(r.URL.Query().Get("max"))
	writePlaylist(w, rewriteMaster(body, r.URL.Query().Get("codec"), maxHeight, r.URL.Query().Get("audio")))
}

func (s *server) handleVariants(w http.ResponseWriter, r *http.Request) {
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
	if v.DASH {
		writeJSON(w, dashVariants(v))
		return
	}
	if !v.HLS {
		writeJSON(w, []Variant{})
		return
	}
	body, err := s.fetchText(v.masterURL)
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, listVariants(body))
}

// handleLanguages lists the audio languages baked into the variants, and the one
// the master playlist plays for ?audio=. It is empty when the manifest carries
// separate audio renditions, which the player lists itself.
func (s *server) handleLanguages(w http.ResponseWriter, r *http.Request) {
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
	out := struct {
		Languages []AudioLang `json:"languages"`
		Selected  string      `json:"selected"`
	}{Languages: []AudioLang{}}
	if v.HLS {
		body, err := s.fetchText(v.masterURL)
		if err != nil {
			httpError(w, http.StatusBadGateway, err)
			return
		}
		out.Languages = muxedLanguages(body)
		out.Selected, _ = muxedAudio(body, r.URL.Query().Get("audio"))
	}
	writeJSON(w, out)
}

func (s *server) handlePlaylist(w http.ResponseWriter, r *http.Request) {
	upstream, err := decodeURL(r.URL.Query().Get("u"), manifestHost)
	if err != nil {
		httpError(w, http.StatusBadRequest, err)
		return
	}
	body, err := s.fetchText(upstream)
	if err != nil {
		var ue *upstreamError
		if errors.As(err, &ue) {
			httpError(w, ue.status, err)
		} else {
			httpError(w, http.StatusBadGateway, err)
		}
		return
	}
	base, _ := url.Parse(upstream)
	writePlaylist(w, rewriteMedia(body, base))
}

func (s *server) handleSegment(w http.ResponseWriter, r *http.Request) {
	upstream, err := decodeURL(r.URL.Query().Get("u"), mediaHost)
	if err != nil {
		httpError(w, http.StatusBadRequest, err)
		return
	}
	s.stream(w, r, upstream)
}

func (s *server) handleProgressive(w http.ResponseWriter, r *http.Request) {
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
	if !v.Progressive {
		httpError(w, http.StatusNotFound, errors.New("no progressive stream"))
		return
	}
	s.stream(w, r, v.progURL)
}

func writePlaylist(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(body))
}

// --- Household state -------------------------------------------------------------------

func (s *server) handleSubscribe(w http.ResponseWriter, r *http.Request) {
	var sub Sub
	if err := readJSON(r, &sub); err != nil || !channelIDRe.MatchString(sub.ID) || !strings.HasPrefix(sub.ID, "UC") {
		httpError(w, http.StatusBadRequest, errors.New("bad subscription"))
		return
	}
	if err := s.store.subscribe(sub); err != nil {
		httpError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, s.store.subs())
}

func (s *server) handleUnsubscribe(w http.ResponseWriter, r *http.Request) {
	if err := s.store.unsubscribe(r.PathValue("id")); err != nil {
		httpError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, s.store.subs())
}

func (s *server) handleProgress(w http.ResponseWriter, r *http.Request) {
	var e HistoryEntry
	if err := readJSON(r, &e); err != nil || !videoIDRe.MatchString(e.ID) {
		httpError(w, http.StatusBadRequest, errors.New("bad history entry"))
		return
	}
	if err := s.store.record(e); err != nil {
		httpError(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleForget(w http.ResponseWriter, r *http.Request) {
	if err := s.store.forget(r.PathValue("id")); err != nil {
		httpError(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleSettings(w http.ResponseWriter, r *http.Request) {
	var patch map[string]json.RawMessage
	if err := readJSON(r, &patch); err != nil {
		httpError(w, http.StatusBadRequest, err)
		return
	}
	if err := s.store.putSettings(patch); err != nil {
		httpError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, s.store.settings())
}

// --- Static app ------------------------------------------------------------------------

// tvAgent matches the browsers of smart TVs and TV boxes: webOS, Tizen, Android
// TV, Fire TV and the like. Everything else gets the phone and desktop app.
var tvAgent = regexp.MustCompile(`(?i)web0s|webos|smart-?tv|tizen|hbbtv|netcast|viera|bravia|aquos|philipstv|nettv|vidaa|roku|crkey|googletv|android tv|\baft[a-z]{1,4}\b|\btv\b|large screen|playstation|xbox`)

// chooseUI picks the app for an app page. ?ui=tv or ?ui=web overrides the
// guess and is remembered in a cookie, for a device the guess gets wrong.
func chooseUI(w http.ResponseWriter, r *http.Request) string {
	if q := r.URL.Query().Get("ui"); q == "tv" || q == "web" {
		http.SetCookie(w, &http.Cookie{Name: "ui", Value: q, Path: "/", MaxAge: 365 * 24 * 3600, SameSite: http.SameSiteLaxMode})
		return q
	}
	if c, err := r.Cookie("ui"); err == nil && (c.Value == "tv" || c.Value == "web") {
		return c.Value
	}
	if tvAgent.MatchString(r.UserAgent()) {
		return "tv"
	}
	return "web"
}

func fileAt(dir, urlPath string) (string, bool) {
	p := filepath.Join(dir, filepath.Clean("/"+urlPath))
	info, err := os.Stat(p)
	return p, err == nil && !info.IsDir()
}

// static serves both apps from one address: their own files by path, and for
// any app page the index of the app that suits the device.
func (s *server) static() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Add("Vary", "User-Agent, Cookie")
		if rest, ok := strings.CutPrefix(r.URL.Path, "/web/"); ok {
			if p, found := fileAt(s.cfg.webAppDir, rest); found {
				http.ServeFile(w, r, p)
				return
			}
		} else if r.URL.Path != "/" {
			if p, found := fileAt(s.cfg.webDir, r.URL.Path); found {
				http.ServeFile(w, r, p)
				return
			}
		}
		if chooseUI(w, r) == "web" {
			http.ServeFile(w, r, filepath.Join(s.cfg.webAppDir, "index.html"))
		} else {
			http.ServeFile(w, r, filepath.Join(s.cfg.webDir, "index.html"))
		}
	})
}

// --- Helpers ---------------------------------------------------------------------------

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func readJSON(r *http.Request, v any) error {
	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(v)
}

func httpError(w http.ResponseWriter, status int, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
}

func ytFail(w http.ResponseWriter, err error) {
	var ye *ytError
	if errors.As(err, &ye) {
		httpError(w, http.StatusUnprocessableEntity, err)
		return
	}
	log.Printf("upstream error: %v", err)
	httpError(w, http.StatusBadGateway, err)
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// logRequests logs API calls only; segment requests would drown everything else.
func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/api/hls/") ||
			strings.HasPrefix(r.URL.Path, "/api/cast/") {
			next.ServeHTTP(w, r)
			return
		}
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		log.Printf("%s %s %d %s", r.Method, r.URL.Path, sw.status, time.Since(start).Round(time.Millisecond))
	})
}
