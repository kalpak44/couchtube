package main

import (
	"strings"
	"unicode"
)

// titleScripts is each language a Home row can be limited to, by the script its
// titles are written in. YouTube search has no language filter, so a row asks in
// that language and keeps the titles that read as it.
var titleScripts = map[string]func(string) bool{
	"ru": func(t string) bool { return has(t, unicode.Cyrillic) && !strings.ContainsAny(t, "іїєґІЇЄҐ") },
	"uk": func(t string) bool { return strings.ContainsAny(t, "іїєґІЇЄҐ") },
	"bg": func(t string) bool {
		return has(t, unicode.Cyrillic) && !strings.ContainsAny(t, "ыэёЫЭЁіїєґІЇЄҐ")
	},
	"en": latinOnly,
	"de": latinOnly,
	"es": latinOnly,
	"fr": latinOnly,
	"it": latinOnly,
	"pt": latinOnly,
	"pl": latinOnly,
	"tr": latinOnly,
	"ja": func(t string) bool { return has(t, unicode.Hiragana, unicode.Katakana) },
	"ko": func(t string) bool { return has(t, unicode.Hangul) },
	"zh": func(t string) bool { return has(t, unicode.Han) && !has(t, unicode.Hiragana, unicode.Katakana) },
	"ar": func(t string) bool { return has(t, unicode.Arabic) },
	"hi": func(t string) bool { return has(t, unicode.Devanagari) },
}

func has(t string, tables ...*unicode.RangeTable) bool {
	for _, r := range t {
		if unicode.IsOneOf(tables, r) {
			return true
		}
	}
	return false
}

// latinOnly cannot tell Latin-script languages apart; the search language
// does that, and this drops the titles in other scripts.
func latinOnly(t string) bool {
	latin := false
	for _, r := range t {
		if unicode.IsLetter(r) {
			if !unicode.Is(unicode.Latin, r) {
				return false
			}
			latin = true
		}
	}
	return latin
}

func filterLanguage(items []Item, lang string) []Item {
	keep := titleScripts[lang]
	if keep == nil {
		return items
	}
	out := items[:0]
	for _, it := range items {
		if keep(it.Title) {
			out = append(out, it)
		}
	}
	return out
}
