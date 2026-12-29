package main

import (
	"encoding/json"
	"testing"
)

// A TV history page: a tile with its watched bar, then a web-style renderer,
// and a continuation for the next page.
const historyPage = `{"contents":{"tvBrowseRenderer":{"content":{"sectionListRenderer":{"contents":[
 {"shelfRenderer":{"content":{"horizontalListRenderer":{"items":[
  {"tileRenderer":{"contentId":"aqz-KE-bpKQ","contentType":"TILE_CONTENT_TYPE_VIDEO",
   "metadata":{"tileMetadataRenderer":{"title":{"simpleText":"Big Buck Bunny"},
    "lines":[{"lineRenderer":{"items":[{"lineItemRenderer":{"text":{"runs":[{"text":"Blender"}]}}}]}}]}},
   "header":{"tileHeaderRenderer":{"thumbnailOverlays":[
    {"thumbnailOverlayTimeStatusRenderer":{"text":{"simpleText":"10:34"}}},
    {"thumbnailOverlayResumePlaybackRenderer":{"percentDurationWatched":40}}]}}}},
  {"gridVideoRenderer":{"videoId":"hUYP14z7zOQ","title":{"runs":[{"text":"Games"}]},
   "shortBylineText":{"runs":[{"text":"MrBeast","navigationEndpoint":{"browseEndpoint":{"browseId":"UCX6OQ3DkcsbYNE6H8uQQuVA"}}}]},
   "lengthText":{"simpleText":"23:05"}}}
 ]}}}}],
 "continuations":[{"nextContinuationData":{"continuation":"NEXT"}}]}}}}}`

func TestCollectVideosReadsTilesAndRenderers(t *testing.T) {
	var resp map[string]any
	if err := json.Unmarshal([]byte(historyPage), &resp); err != nil {
		t.Fatal(err)
	}
	items := []Item{}
	collectVideos(resp, &items, map[string]bool{})
	if len(items) != 2 {
		t.Fatalf("got %d items: %+v", len(items), items)
	}
	a, b := items[0], items[1]
	if a.ID != "aqz-KE-bpKQ" || a.Title != "Big Buck Bunny" || a.Channel != "Blender" || a.Duration != 634 || a.Watched != 0.4 {
		t.Errorf("tile: %+v", a)
	}
	if b.ID != "hUYP14z7zOQ" || b.Channel != "MrBeast" || b.ChannelID != "UCX6OQ3DkcsbYNE6H8uQQuVA" || b.Duration != 1385 {
		t.Errorf("renderer: %+v", b)
	}
	if c := findContinuation(resp); c != "NEXT" {
		t.Errorf("continuation %q", c)
	}
}

func TestCollectChannelsReadsBothShapes(t *testing.T) {
	var resp map[string]any
	_ = json.Unmarshal([]byte(`{"items":[
	  {"gridChannelRenderer":{"channelId":"UCHnyfMqiRRG1u-2MsSQLbXA","title":{"simpleText":"Veritasium"},
	   "thumbnail":{"thumbnails":[{"url":"//yt3.ggpht.com/a=s88"},{"url":"//yt3.ggpht.com/a=s176"}]}}},
	  {"tileRenderer":{"contentId":"UCX6OQ3DkcsbYNE6H8uQQuVA","contentType":"TILE_CONTENT_TYPE_CHANNEL",
	   "metadata":{"tileMetadataRenderer":{"title":{"simpleText":"MrBeast"}}},
	   "header":{"tileHeaderRenderer":{"thumbnail":{"thumbnails":[{"url":"https://yt3.ggpht.com/b"}]}}}}}]}`), &resp)
	chans := []ChannelEntry{}
	collectChannels(resp, &chans, map[string]bool{})
	if len(chans) != 2 || chans[0].Name != "Veritasium" || chans[0].Avatar != "https://yt3.ggpht.com/a=s176" ||
		chans[1].Name != "MrBeast" || chans[1].Avatar != "https://yt3.ggpht.com/b" {
		t.Fatalf("%+v", chans)
	}
}
