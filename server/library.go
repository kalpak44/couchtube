package main

import (
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
)

// The YouTube Music client refuses the TV sign-in, but the TV client reaches
// the music library pages with it: recently played, liked songs, library
// playlists, artists and albums. Their tiles are converted to music items.

// tileTexts is a tile's title followed by every text on its metadata lines.
func tileTexts(t map[string]any) []string {
	meta, _ := find(t["metadata"], "tileMetadataRenderer").(map[string]any)
	out := []string{textOf(meta["title"])}
	lines, _ := meta["lines"].([]any)
	for _, l := range lines {
		items, _ := find(l, "items").([]any)
		for _, it := range items {
			if s := textOf(find(it, "text")); s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

func musicFromTile(t map[string]any) *MusicItem {
	ct, _ := t["contentType"].(string)
	texts := tileTexts(t)
	sel := t["onSelectCommand"]
	thumb := bigThumb(t["header"])
	switch {
	case strings.HasSuffix(ct, "VIDEO"):
		id, _ := find(sel, "videoId").(string)
		if id == "" {
			id, _ = t["contentId"].(string)
		}
		if !videoIDRe.MatchString(id) {
			return nil
		}
		it := &MusicItem{Type: "song", ID: id, Title: texts[0], Thumb: thumb}
		if len(texts) > 1 {
			it.Artist = texts[1]
		}
		if ts, ok := find(t["header"], "thumbnailOverlayTimeStatusRenderer").(map[string]any); ok {
			it.Duration = parseClock(textOf(ts["text"]))
		}
		return it
	case strings.HasSuffix(ct, "PLAYLIST"):
		id, _ := find(sel, "browseId").(string)
		if id == "" {
			return nil
		}
		return &MusicItem{Type: "playlist", ID: id, Title: texts[0], Subtitle: strings.Join(texts[1:], " • "), Thumb: thumb}
	case strings.HasSuffix(ct, "CHANNEL"):
		id, _ := find(sel, "browseId").(string)
		if !strings.HasPrefix(id, "UC") {
			return nil
		}
		return &MusicItem{Type: "artist", ID: id, Title: texts[0], Thumb: thumb}
	}
	return nil
}

func tilesToMusic(v any, out *[]MusicItem, seen map[string]bool) {
	switch t := v.(type) {
	case []any:
		for _, c := range t {
			tilesToMusic(c, out, seen)
		}
	case map[string]any:
		if tile, ok := t["tileRenderer"].(map[string]any); ok {
			if it := musicFromTile(tile); it != nil && !seen[it.Type+it.ID] {
				seen[it.Type+it.ID] = true
				*out = append(*out, *it)
			}
			return
		}
		for _, c := range t {
			tilesToMusic(c, out, seen)
		}
	}
}

// accountMusic reads one library page, and up to pages-1 continuations.
func (a *account) accountMusic(browseID string, pages int) ([]MusicItem, error) {
	items := []MusicItem{}
	seen := map[string]bool{}
	body := map[string]any{"browseId": browseID}
	for p := 0; p < pages; p++ {
		resp, err := a.innertube("browse", body)
		if err != nil {
			if p > 0 {
				break
			}
			return nil, err
		}
		tilesToMusic(resp, &items, seen)
		next := findContinuation(resp)
		if next == "" {
			break
		}
		body = map[string]any{"continuation": next}
	}
	return items, nil
}

// The library landing page links artists to their channels; the artists page
// itself only starts each one's radio, so artists come from the landing page.
var libraryShelves = []struct{ title, browseID, kind string }{
	{"Recently played", "FEmusic_last_played", "song"},
	{"Liked music", "FEmusic_liked_videos", "song"},
	{"Your playlists", "FEmusic_liked_playlists", "playlist"},
	{"Your playlists", "FEplaylist_aggregation", "playlist"},
	{"Your artists", "FEmusic_library_landing", "artist"},
	{"Saved albums", "FEmusic_liked_albums", ""},
}

func (s *server) handleMusicLibrary(w http.ResponseWriter, r *http.Request) {
	if !s.account.signedIn() {
		httpError(w, http.StatusUnauthorized, errSignedOut)
		return
	}
	shelves, err := s.musicLibrary.get("library", fixed[[]MusicShelf](5*time.Minute), func() ([]MusicShelf, error) {
		results := make([][]MusicItem, len(libraryShelves))
		var wg sync.WaitGroup
		for i, src := range libraryShelves {
			wg.Add(1)
			go func(i int, id string) {
				defer wg.Done()
				items, err := s.account.accountMusic(id, 1)
				if err == nil {
					results[i] = items
				}
			}(i, src.browseID)
		}
		wg.Wait()
		// Shelves sharing a title merge, so both playlist sources make one row.
		out := []MusicShelf{}
		index := map[string]int{}
		seen := map[string]bool{}
		for i, src := range libraryShelves {
			for _, it := range results[i] {
				if seen[it.Type+it.ID] || (src.kind != "" && it.Type != src.kind) {
					continue
				}
				seen[it.Type+it.ID] = true
				j, ok := index[src.title]
				if !ok {
					j = len(out)
					index[src.title] = j
					out = append(out, MusicShelf{Title: src.title})
				}
				out[j].Items = append(out[j].Items, it)
			}
		}
		if len(out) == 0 {
			return nil, errors.New("the library is empty or unreachable")
		}
		return out, nil
	})
	if err != nil {
		httpError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, shelves)
}

// privatePlaylist opens a playlist only the account can see, such as Liked
// Music or one of its own, through the TV client.
func (s *server) privatePlaylist(id string) (*MusicPage, error) {
	items, err := s.account.accountMusic(id, 8)
	if err != nil {
		return nil, err
	}
	songs := []MusicItem{}
	for _, it := range items {
		if it.Type == "song" {
			songs = append(songs, it)
		}
	}
	if len(songs) == 0 {
		return nil, errors.New("empty playlist")
	}
	p := &MusicPage{Title: playlistTitles[id], Shelves: []MusicShelf{{Title: "Songs", Items: songs}}}
	if p.Title == "" {
		p.Title = "Playlist"
	}
	p.Subtitle = strings.TrimSpace(strings.Join([]string{"Your library", plural(len(songs), "song")}, " • "))
	p.Thumb = songs[0].Thumb
	return p, nil
}

var playlistTitles = map[string]string{"VLLM": "Liked music", "VLLL": "Liked videos", "VLWL": "Watch later"}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return itoa(n) + " " + word + "s"
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
