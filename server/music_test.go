package main

import "testing"

func TestPickAudioPrefersOriginalHighBitrate(t *testing.T) {
	master := `#EXTM3U
#EXT-X-MEDIA:URI="https://m/233/ar",TYPE=AUDIO,GROUP-ID="233",LANGUAGE="ar",NAME="Arabic - dubbed",DEFAULT=NO
#EXT-X-MEDIA:URI="https://m/234/ar",TYPE=AUDIO,GROUP-ID="234",LANGUAGE="ar",NAME="Arabic - dubbed",DEFAULT=NO
#EXT-X-MEDIA:URI="https://m/234/en",TYPE=AUDIO,GROUP-ID="234",LANGUAGE="en",NAME="English - original",DEFAULT=NO
#EXT-X-MEDIA:URI="https://m/233/en",TYPE=AUDIO,GROUP-ID="233",LANGUAGE="en",NAME="English - original",DEFAULT=NO
`
	if got := pickAudio(master); got != "https://m/234/en" {
		t.Fatalf("got %s", got)
	}
}

func TestFillCreditsSkipsDurationsAndCounts(t *testing.T) {
	it := &MusicItem{Type: "song"}
	fillCredits(it, []map[string]any{{"text": "Song"}, {"text": " • "}, {"text": "Daft Punk"}, {"text": " • "}, {"text": "6:10"}, {"text": "869M plays"}})
	if it.Artist != "Daft Punk" || it.Duration != 370 {
		t.Fatalf("%+v", it)
	}
}
