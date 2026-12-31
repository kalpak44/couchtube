package main

import (
	"strings"
	"testing"
)

func TestParseStoryboardTakesSharpestLevel(t *testing.T) {
	spec := "https://i.ytimg.com/sb/ID/storyboard3_L$L/$N.jpg?sqp=x|48#27#100#10#10#0#default#s1|80#45#100#10#10#2000#M$M#s2|160#90#100#5#5#2000#M$M#s3"
	sb := parseStoryboard(spec, 200)
	if sb == nil || sb.Width != 160 || sb.Cols != 5 || len(sb.Sheets) != 4 || sb.Interval != 2 {
		t.Fatalf("storyboard %+v", sb)
	}
	if want := "https://i.ytimg.com/sb/ID/storyboard3_L2/M3.jpg?sqp=x&sigh=s3"; sb.Sheets[3] != want {
		t.Fatalf("sheet %q, want %q", sb.Sheets[3], want)
	}
}

func TestDashManifestPicksFamilyAndAudioLanguages(t *testing.T) {
	v := &Video{Duration: 60, video: []dashStream{
		{Itag: 337, Mime: "video/webm", Codecs: "vp9.2", Height: 2160, HDR: true, Bitrate: 9, URL: "https://r.googlevideo.com/a"},
		{Itag: 248, Mime: "video/webm", Codecs: "vp9", Height: 1080, Bitrate: 5, URL: "https://r.googlevideo.com/b"},
		{Itag: 137, Mime: "video/mp4", Codecs: "avc1.640028", Height: 1080, Bitrate: 4, URL: "https://r.googlevideo.com/c"},
	}, audio: []dashStream{
		{Itag: 251, Mime: "audio/webm", Codecs: "opus", Lang: "en-US", LangName: "English (US)", Bitrate: 2, URL: "https://r.googlevideo.com/d"},
		{Itag: 251, Mime: "audio/webm", Codecs: "opus", Lang: "ru", LangName: "Russian original", Original: true, Bitrate: 2, URL: "https://r.googlevideo.com/e"},
	}}
	hdr := dashManifest(v, "hdr", 0)
	if !strings.Contains(hdr, `id="337-"`) || strings.Contains(hdr, `id="248-"`) {
		t.Fatalf("hdr manifest picked the wrong family:\n%s", hdr)
	}
	if capped := dashManifest(v, "hdr", 1080); !strings.Contains(capped, `id="248-"`) || strings.Contains(capped, `id="337-"`) {
		t.Fatalf("a 1080p cap should fall back to SDR VP9:\n%s", capped)
	}
	if ru, en := strings.Index(hdr, `lang="ru"`), strings.Index(hdr, `lang="en-US"`); ru < 0 || en < 0 || ru > en {
		t.Fatalf("the original language should come first:\n%s", hdr)
	}
	if !strings.Contains(hdr, `<Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>`) {
		t.Fatalf("the original is not marked main")
	}
}

func TestSplitMime(t *testing.T) {
	if m, c := splitMime(`video/mp4; codecs="avc1.640028"`); m != "video/mp4" || c != "avc1.640028" {
		t.Fatalf("%q %q", m, c)
	}
}

func TestAdWaitAddsPreRollAds(t *testing.T) {
	p := map[string]any{
		"adPlacements": []any{
			map[string]any{"adPlacementRenderer": map[string]any{
				"config":   map[string]any{"adPlacementConfig": map[string]any{"kind": "AD_PLACEMENT_KIND_START"}},
				"renderer": map[string]any{"instreamVideoAdRenderer": map[string]any{"playerVars": "length_seconds=15&x=1"}},
			}},
			map[string]any{"adPlacementRenderer": map[string]any{
				"config":   map[string]any{"adPlacementConfig": map[string]any{"kind": "AD_PLACEMENT_KIND_MILLISECONDS"}},
				"renderer": map[string]any{"instreamVideoAdRenderer": map[string]any{"playerVars": "length_seconds=30"}},
			}},
		},
		"adSlots": []any{map[string]any{"adSlotRenderer": map[string]any{
			"adSlotMetadata": map[string]any{"triggerEvent": "SLOT_TRIGGER_EVENT_BEFORE_CONTENT"},
			"fulfillmentContent": map[string]any{"fulfilledLayout": map[string]any{"playerBytesAdLayoutRenderer": map[string]any{
				"renderingContent": map[string]any{"instreamVideoAdRenderer": map[string]any{"skipOffsetMilliseconds": 5000.0, "playerVars": "length_seconds=60"}},
			}}},
		}}},
	}
	if got := adWait(p); got.Seconds() != 20 {
		t.Fatalf("wait %v, want 20s: a 15s pre-roll plus one skippable after 5s; a mid-roll does not count", got)
	}
}
