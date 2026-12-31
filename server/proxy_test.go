package main

import (
	"net/url"
	"strings"
	"testing"
)

const master = `#EXTM3U
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:URI="https://manifest.googlevideo.com/a/ar",TYPE=AUDIO,GROUP-ID="234",LANGUAGE="ar",NAME="Arabic - dubbed",DEFAULT=NO,AUTOSELECT=YES
#EXT-X-MEDIA:URI="https://manifest.googlevideo.com/a/en",TYPE=AUDIO,GROUP-ID="234",LANGUAGE="en",NAME="English - original",DEFAULT=NO,AUTOSELECT=YES
#EXT-X-MEDIA:URI="https://www.youtube.com/api/timedtext",TYPE=SUBTITLES,GROUP-ID="vtt",NAME="English"
#EXT-X-STREAM-INF:BANDWIDTH=7206106,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=60,VIDEO-RANGE=SDR,AUDIO="234",SUBTITLES="vtt",CLOSED-CAPTIONS=NONE
https://manifest.googlevideo.com/v/avc1080
#EXT-X-STREAM-INF:BANDWIDTH=27993679,CODECS="vp09.00.51.08,mp4a.40.2",RESOLUTION=3840x2160,FRAME-RATE=60,VIDEO-RANGE=SDR,AUDIO="234"
https://manifest.googlevideo.com/v/vp9-2160
#EXT-X-STREAM-INF:BANDWIDTH=30000000,CODECS="vp09.02.51.10.01.09.16.09.00,mp4a.40.2",RESOLUTION=3840x2160,FRAME-RATE=60,VIDEO-RANGE=PQ,AUDIO="234"
https://manifest.googlevideo.com/v/hdr-2160
`

func variants(out string) []string {
	var v []string
	for _, l := range strings.Split(out, "\n") {
		if strings.HasPrefix(l, "#EXT-X-STREAM-INF") {
			v = append(v, codecsAttr.FindStringSubmatch(l)[1])
		}
	}
	return v
}

func TestRewriteMasterPicksOneCodecFamily(t *testing.T) {
	cases := map[string]string{"avc": "avc1", "vp9": "vp09.00", "hdr": "vp09.02", "bogus": "avc1"}
	for profile, prefix := range cases {
		v := variants(rewriteMaster(master, profile, 0, ""))
		if len(v) != 1 || !strings.HasPrefix(v[0], prefix) {
			t.Errorf("profile %s: got %v, want one %s variant", profile, v, prefix)
		}
	}
}

func TestRewriteMasterFallsBackBelowHeightCap(t *testing.T) {
	// No HDR variant fits under 1080p, so it falls through to H.264.
	v := variants(rewriteMaster(master, "hdr", 1080, ""))
	if len(v) != 1 || !strings.HasPrefix(v[0], "avc1") {
		t.Fatalf("got %v", v)
	}
}

func TestRewriteMasterProxiesAndMarksOriginalAudio(t *testing.T) {
	out := rewriteMaster(master, "avc", 0, "")
	if strings.Contains(out, "googlevideo.com") {
		t.Error("an upstream URL escaped the proxy")
	}
	if strings.Contains(out, "TYPE=SUBTITLES") || strings.Contains(out, "SUBTITLES=") {
		t.Error("subtitle renditions were not removed")
	}
	for _, l := range strings.Split(out, "\n") {
		if !strings.Contains(l, "TYPE=AUDIO") {
			continue
		}
		original := strings.Contains(l, "original")
		if original != strings.Contains(l, "DEFAULT=YES") {
			t.Errorf("wrong default flag: %s", l)
		}
	}
}

func TestRewriteMediaResolvesSegments(t *testing.T) {
	base, _ := url.Parse("https://manifest.googlevideo.com/api/manifest/hls_playlist/index.m3u8")
	out := rewriteMedia("#EXTM3U\n#EXTINF:4.0,\nhttps://rr1.googlevideo.com/seg/1\n#EXTINF:4.0,\nseg/2\n", base)
	lines := strings.Split(strings.TrimSpace(out), "\n")
	got, err := decodeURL(strings.TrimPrefix(lines[4], "/api/hls/s?u="), mediaHost)
	if err != nil || got != "https://manifest.googlevideo.com/api/manifest/hls_playlist/seg/2" {
		t.Fatalf("relative segment: got %q, %v", got, err)
	}
	got, err = decodeURL(strings.TrimPrefix(lines[2], "/api/hls/s?u="), mediaHost)
	if err != nil || got != "https://rr1.googlevideo.com/seg/1" {
		t.Fatalf("got %q, %v", got, err)
	}
}

func TestDecodeURLRefusesOtherHosts(t *testing.T) {
	for _, u := range []string{"https://example.com/x", "http://rr1.googlevideo.com/x", "https://googlevideo.com.evil.net/x"} {
		if _, err := decodeURL(encodeURL(u), mediaHost); err == nil {
			t.Errorf("%s was allowed", u)
		}
	}
}

func TestListVariantsCoversEveryFamily(t *testing.T) {
	got := map[string]int{}
	for _, v := range listVariants(master) {
		got[v.Profile] = v.Height
	}
	want := map[string]int{"avc": 1080, "vp9": 2160, "hdr": 2160}
	for p, h := range want {
		if got[p] != h {
			t.Errorf("%s: got %d, want %d (all: %v)", p, got[p], h, got)
		}
	}
}
