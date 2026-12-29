package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// --- SponsorBlock ----------------------------------------------------------------------

type Segment struct {
	Category string  `json:"category"`
	Action   string  `json:"action"`
	Start    float64 `json:"start"`
	End      float64 `json:"end"`
}

// sponsorSegments asks by hash prefix, so SponsorBlock never learns which video
// is being watched.
func (s *server) sponsorSegments(id string) ([]Segment, error) {
	sum := sha256.Sum256([]byte(id))
	prefix := hex.EncodeToString(sum[:])[:4]
	q := url.Values{}
	q.Set("categories", `["sponsor","selfpromo","interaction","intro","outro","preview","music_offtopic","filler","poi_highlight"]`)
	q.Set("actionTypes", `["skip","mute","poi"]`)
	resp, err := s.client.Get("https://sponsor.ajay.app/api/skipSegments/" + prefix + "?" + q.Encode())
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return []Segment{}, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, &upstreamError{status: resp.StatusCode}
	}
	var body []struct {
		VideoID  string `json:"videoID"`
		Segments []struct {
			Category   string    `json:"category"`
			ActionType string    `json:"actionType"`
			Segment    []float64 `json:"segment"`
		} `json:"segments"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return nil, err
	}
	out := []Segment{}
	for _, v := range body {
		if v.VideoID != id {
			continue
		}
		for _, seg := range v.Segments {
			if len(seg.Segment) == 2 {
				out = append(out, Segment{Category: seg.Category, Action: seg.ActionType, Start: seg.Segment[0], End: seg.Segment[1]})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Start < out[j].Start })
	return out, nil
}

// --- Search suggestions ----------------------------------------------------------------

func (s *server) suggestions(q string) ([]string, error) {
	resp, err := s.client.Get("https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=" + url.QueryEscape(q))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var body []json.RawMessage
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&body); err != nil {
		return nil, err
	}
	out := []string{}
	if len(body) > 1 {
		_ = json.Unmarshal(body[1], &out)
	}
	return out, nil
}

// --- Subscription feed -----------------------------------------------------------------

type atomFeed struct {
	Entries []struct {
		VideoID   string `xml:"videoId"`
		ChannelID string `xml:"channelId"`
		Title     string `xml:"title"`
		Published string `xml:"published"`
		Author    struct {
			Name string `xml:"name"`
		} `xml:"author"`
		Links []struct {
			Href string `xml:"href,attr"`
		} `xml:"link"`
		Group struct {
			Community struct {
				Statistics struct {
					Views int64 `xml:"views,attr"`
				} `xml:"statistics"`
			} `xml:"community"`
		} `xml:"group"`
	} `xml:"entry"`
}

// channelFeed reads the channel's public feed, which carries publish times that
// flat listings lack, so videos from many channels can be merged by date.
func (s *server) channelFeed(sub Sub) ([]Item, error) {
	return s.feeds.get(sub.ID, fixed[[]Item](15*time.Minute), func() ([]Item, error) {
		resp, err := s.client.Get("https://www.youtube.com/feeds/videos.xml?channel_id=" + url.QueryEscape(sub.ID))
		if err == nil && resp.StatusCode == http.StatusOK {
			defer resp.Body.Close()
			var f atomFeed
			if err := xml.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&f); err == nil {
				items := []Item{}
				for _, e := range f.Entries {
					if isShort(e.Links) {
						continue
					}
					t, _ := time.Parse(time.RFC3339, e.Published)
					items = append(items, Item{
						ID: e.VideoID, Title: e.Title, Channel: first(e.Author.Name, sub.Name),
						ChannelID: sub.ID, Views: e.Group.Community.Statistics.Views, Published: t.Unix(),
					})
				}
				return items, nil
			}
		} else if err == nil {
			resp.Body.Close()
		}
		// The feed endpoint has had outages; the channel page still lists videos.
		p, err := s.yt.flat("https://www.youtube.com/channel/"+sub.ID+"/videos", 1, 10)
		if err != nil {
			return nil, err
		}
		return p.items(sub.Name, sub.ID), nil
	})
}

func isShort(links []struct {
	Href string `xml:"href,attr"`
}) bool {
	for _, l := range links {
		if strings.Contains(l.Href, "/shorts/") {
			return true
		}
	}
	return false
}

func (s *server) subscriptionFeed() []Item {
	subs := s.store.subs()
	var (
		mu  sync.Mutex
		all []Item
		wg  sync.WaitGroup
	)
	sem := make(chan struct{}, 6)
	for _, sub := range subs {
		wg.Add(1)
		go func(sub Sub) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			items, err := s.channelFeed(sub)
			if err != nil {
				return
			}
			mu.Lock()
			all = append(all, items...)
			mu.Unlock()
		}(sub)
	}
	wg.Wait()
	sort.SliceStable(all, func(i, j int) bool { return all[i].Published > all[j].Published })
	if len(all) > 120 {
		all = all[:120]
	}
	if all == nil {
		all = []Item{}
	}
	return all
}
