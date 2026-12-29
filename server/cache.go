package main

import (
	"sync"
	"time"
)

// cache is a TTL map that also collapses concurrent loads of one key into a
// single call, so a TV prefetch and the play that follows run yt-dlp once.
type cache[T any] struct {
	mu      sync.Mutex
	entries map[string]cacheEntry[T]
	calls   map[string]*cacheCall[T]
	max     int
}

type cacheEntry[T any] struct {
	value   T
	expires time.Time
}

type cacheCall[T any] struct {
	done  chan struct{}
	value T
	err   error
}

func newCache[T any](max int) *cache[T] {
	return &cache[T]{entries: map[string]cacheEntry[T]{}, calls: map[string]*cacheCall[T]{}, max: max}
}

func (c *cache[T]) get(key string, ttl func(T) time.Duration, load func() (T, error)) (T, error) {
	c.mu.Lock()
	if e, ok := c.entries[key]; ok && time.Now().Before(e.expires) {
		c.mu.Unlock()
		return e.value, nil
	}
	if call, ok := c.calls[key]; ok {
		c.mu.Unlock()
		<-call.done
		return call.value, call.err
	}
	call := &cacheCall[T]{done: make(chan struct{})}
	c.calls[key] = call
	c.mu.Unlock()

	call.value, call.err = load()

	c.mu.Lock()
	delete(c.calls, key)
	if call.err == nil {
		if d := ttl(call.value); d > 0 {
			c.evictLocked()
			c.entries[key] = cacheEntry[T]{value: call.value, expires: time.Now().Add(d)}
		}
	}
	c.mu.Unlock()
	close(call.done)
	return call.value, call.err
}

func (c *cache[T]) del(key string) {
	c.mu.Lock()
	delete(c.entries, key)
	c.mu.Unlock()
}

func (c *cache[T]) evictLocked() {
	if len(c.entries) < c.max {
		return
	}
	now := time.Now()
	for k, e := range c.entries {
		if now.After(e.expires) {
			delete(c.entries, k)
		}
	}
	for k := range c.entries {
		if len(c.entries) < c.max {
			break
		}
		delete(c.entries, k)
	}
}

func fixed[T any](d time.Duration) func(T) time.Duration {
	return func(T) time.Duration { return d }
}
