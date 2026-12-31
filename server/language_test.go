package main

import "testing"

func TestTitleScripts(t *testing.T) {
	cases := []struct {
		lang, title string
		want        bool
	}{
		{"ru", "Новая волна автоподстав 2025!", true},
		{"ru", "Як зварити український борщ", false},
		{"uk", "Як зварити український борщ", true},
		{"ru", "The New Wave of Car Scams", false},
		{"en", "The New Wave of Car Scams", true},
		{"en", "Новая волна", false},
		{"ja", "猫の動画まとめ", true},
		{"zh", "猫の動画まとめ", false},
	}
	for _, c := range cases {
		if got := titleScripts[c.lang](c.title); got != c.want {
			t.Errorf("%s %q = %v, want %v", c.lang, c.title, got, c.want)
		}
	}
	if n := len(filterLanguage([]Item{{Title: "Кошки"}, {Title: "Cats"}}, "ru")); n != 1 {
		t.Errorf("filter kept %d", n)
	}
}
