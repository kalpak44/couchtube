package main

import (
	"encoding/json"
	"errors"
	"os"
	"sort"
	"sync"
	"time"
)

// store keeps one household's subscriptions, watch history and settings in a
// single JSON file, so every TV and browser in the house shares them.
type store struct {
	mu    sync.Mutex
	path  string
	state state
}

type state struct {
	Subs     []Sub                      `json:"subs"`
	History  []HistoryEntry             `json:"history"`
	Searches []string                   `json:"searches"`
	Settings map[string]json.RawMessage `json:"settings"`
}

type Sub struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Avatar string `json:"avatar,omitempty"`
	Added  int64  `json:"added"`
}

type HistoryEntry struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	Channel   string  `json:"channel,omitempty"`
	ChannelID string  `json:"channelId,omitempty"`
	Duration  float64 `json:"duration,omitempty"`
	Position  float64 `json:"position"`
	Live      bool    `json:"live,omitempty"`
	Updated   int64   `json:"updated"`
}

const (
	maxHistory  = 500
	maxSearches = 20
)

func openStore(path string) (*store, error) {
	s := &store{path: path}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		s.state = state{}
	} else if err != nil {
		return nil, err
	} else if err := json.Unmarshal(b, &s.state); err != nil {
		return nil, err
	}
	if s.state.Settings == nil {
		s.state.Settings = map[string]json.RawMessage{}
	}
	if s.state.Subs == nil {
		s.state.Subs = []Sub{}
	}
	if s.state.History == nil {
		s.state.History = []HistoryEntry{}
	}
	if s.state.Searches == nil {
		s.state.Searches = []string{}
	}
	return s, nil
}

// saveLocked writes through a temporary file, so a crash mid-write never leaves
// a truncated state file behind.
func (s *store) saveLocked() error {
	b, err := json.Marshal(s.state)
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *store) subs() []Sub {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append(make([]Sub, 0, len(s.state.Subs)), s.state.Subs...)
}

func (s *store) subscribe(sub Sub) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, existing := range s.state.Subs {
		if existing.ID == sub.ID {
			sub.Added = existing.Added
			s.state.Subs[i] = sub
			return s.saveLocked()
		}
	}
	sub.Added = time.Now().Unix()
	s.state.Subs = append(s.state.Subs, sub)
	sort.SliceStable(s.state.Subs, func(i, j int) bool { return s.state.Subs[i].Name < s.state.Subs[j].Name })
	return s.saveLocked()
}

func (s *store) unsubscribe(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.state.Subs[:0]
	for _, sub := range s.state.Subs {
		if sub.ID != id {
			out = append(out, sub)
		}
	}
	s.state.Subs = out
	return s.saveLocked()
}

func (s *store) history() []HistoryEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append(make([]HistoryEntry, 0, len(s.state.History)), s.state.History...)
}

func (s *store) position(id string) float64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, h := range s.state.History {
		if h.ID == id {
			return h.Position
		}
	}
	return 0
}

// record moves the entry to the front, so history reads newest first.
func (s *store) record(e HistoryEntry) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	e.Updated = time.Now().Unix()
	out := make([]HistoryEntry, 0, len(s.state.History)+1)
	out = append(out, e)
	for _, h := range s.state.History {
		if h.ID != e.ID {
			out = append(out, h)
		}
	}
	if len(out) > maxHistory {
		out = out[:maxHistory]
	}
	s.state.History = out
	return s.saveLocked()
}

func (s *store) forget(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id == "" {
		s.state.History = []HistoryEntry{}
	} else {
		out := s.state.History[:0]
		for _, h := range s.state.History {
			if h.ID != id {
				out = append(out, h)
			}
		}
		s.state.History = out
	}
	return s.saveLocked()
}

func (s *store) searches() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append(make([]string, 0, len(s.state.Searches)), s.state.Searches...)
}

func (s *store) addSearch(q string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []string{q}
	for _, existing := range s.state.Searches {
		if existing != q && len(out) < maxSearches {
			out = append(out, existing)
		}
	}
	s.state.Searches = out
	return s.saveLocked()
}

func (s *store) settings() map[string]json.RawMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]json.RawMessage, len(s.state.Settings))
	for k, v := range s.state.Settings {
		out[k] = v
	}
	return out
}

func (s *store) putSettings(patch map[string]json.RawMessage) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range patch {
		s.state.Settings[k] = v
	}
	return s.saveLocked()
}
