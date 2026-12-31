package main

import (
	"strings"
	"testing"
)

// The muxed form YouTube serves a signed-in web session: one variant per quality
// and audio track, the dub and the original each baked in.
const muxedMaster = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="mp4a.40.5,avc1.4D400C",RESOLUTION=256x144
https://manifest.googlevideo.com/untagged/144
#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="mp4a.40.5,avc1.4D400C",RESOLUTION=256x144,YT-EXT-XTAGS="ChQKBWFjb250EgtkdWJiZWQtYXV0bwoNCgRsYW5nEgVlbi1VUw",YT-EXT-AUDIO-CONTENT-ID="en-US.10"
https://manifest.googlevideo.com/en/144
#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="mp4a.40.5,avc1.4D400C",RESOLUTION=256x144,YT-EXT-XTAGS="ChEKBWFjb250EghvcmlnaW5hbAoKCgRsYW5nEgJydQ",YT-EXT-AUDIO-CONTENT-ID="ru.4"
https://manifest.googlevideo.com/ru/144
#EXT-X-STREAM-INF:BANDWIDTH=2,CODECS="mp4a.40.5,avc1.4D4015",RESOLUTION=426x240,YT-EXT-XTAGS="ChQKBWFjb250EgtkdWJiZWQtYXV0bwoNCgRsYW5nEgVlbi1VUw",YT-EXT-AUDIO-CONTENT-ID="en-US.10"
https://manifest.googlevideo.com/en/240
#EXT-X-STREAM-INF:BANDWIDTH=2,CODECS="mp4a.40.5,avc1.4D4015",RESOLUTION=426x240,YT-EXT-XTAGS="ChEKBWFjb250EghvcmlnaW5hbAoKCgRsYW5nEgJydQ",YT-EXT-AUDIO-CONTENT-ID="ru.4"
https://manifest.googlevideo.com/ru/240
`

func keptURLs(out string) []string {
	var urls []string
	for _, l := range strings.Split(out, "\n") {
		if strings.HasPrefix(l, "/api/hls/p?u=") {
			u, _ := decodeURL(strings.TrimPrefix(l, "/api/hls/p?u="), manifestHost)
			urls = append(urls, strings.TrimPrefix(u, "https://manifest.googlevideo.com/"))
		}
	}
	return urls
}

func TestMuxedAudioKeepsOneLanguage(t *testing.T) {
	for pref, want := range map[string]string{"": "ru/144 ru/240", "en": "en/144 en/240", "de": "ru/144 ru/240"} {
		if got := strings.Join(keptURLs(rewriteMaster(muxedMaster, "avc", 0, pref)), " "); got != want {
			t.Errorf("audio %q kept %q, want %q", pref, got, want)
		}
	}
}

func TestPickMuxedAudioPrefersCheapestAAC(t *testing.T) {
	master := muxedMaster + `#EXT-X-STREAM-INF:BANDWIDTH=9,CODECS="mp4a.40.2,avc1.4D401F",RESOLUTION=1280x720,YT-EXT-XTAGS="ChEKBWFjb250EghvcmlnaW5hbAoKCgRsYW5nEgJydQ",YT-EXT-AUDIO-CONTENT-ID="ru.4"
https://manifest.googlevideo.com/ru/720
#EXT-X-STREAM-INF:BANDWIDTH=3,CODECS="mp4a.40.2,avc1.4D401E",RESOLUTION=640x360,YT-EXT-XTAGS="ChEKBWFjb250EghvcmlnaW5hbAoKCgRsYW5nEgJydQ",YT-EXT-AUDIO-CONTENT-ID="ru.4"
https://manifest.googlevideo.com/ru/360
#EXT-X-STREAM-INF:BANDWIDTH=3,CODECS="mp4a.40.2,avc1.4D401E",RESOLUTION=640x360,YT-EXT-XTAGS="ChQKBWFjb250EgtkdWJiZWQtYXV0bwoNCgRsYW5nEgVlbi1VUw",YT-EXT-AUDIO-CONTENT-ID="en-US.10"
https://manifest.googlevideo.com/en/360
`
	if got := pickMuxedAudio(master); got != "https://manifest.googlevideo.com/ru/360" {
		t.Fatalf("picked %q", got)
	}
	if got := pickMuxedAudio(muxedMaster); got != "https://manifest.googlevideo.com/ru/144" {
		t.Fatalf("without AAC picked %q", got)
	}
}

func TestMuxedLevelsShareOneAudioCodec(t *testing.T) {
	master := `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="mp4a.40.5,avc1.4D400C",RESOLUTION=256x144
https://manifest.googlevideo.com/144
#EXT-X-STREAM-INF:BANDWIDTH=3,CODECS="mp4a.40.2,avc1.4D401E",RESOLUTION=640x360
https://manifest.googlevideo.com/360
#EXT-X-STREAM-INF:BANDWIDTH=9,CODECS="mp4a.40.2,avc1.640028",RESOLUTION=1920x1080
https://manifest.googlevideo.com/1080
`
	if got := strings.Join(keptURLs(rewriteMaster(master, "avc", 0, "")), " "); got != "360 1080" {
		t.Fatalf("kept %q", got)
	}
}

func TestMuxedLanguagesOriginalFirst(t *testing.T) {
	got := muxedLanguages(muxedMaster)
	if len(got) != 2 || got[0].Lang != "ru" || !got[0].Original || got[0].Name != "Russian" || got[1].Lang != "en-US" || !got[1].Dubbed {
		t.Fatalf("languages %+v", got)
	}
}
