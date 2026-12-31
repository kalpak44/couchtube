// Command couchtube serves a TV-friendly YouTube front end: a JSON API backed by
// yt-dlp, an HLS proxy for the streams, and the static web app.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type config struct {
	addr       string
	dataDir    string
	webDir     string
	webAppDir  string
	ytdlp      string
	maxProcs   int
	autoUpdate bool
	castName   string
	cast       bool
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	cfg := config{
		addr:       env("LISTEN_ADDR", ":8080"),
		dataDir:    env("DATA_DIR", "/data"),
		webDir:     env("WEB_DIR", "/app/web"),
		webAppDir:  env("WEBAPP_DIR", "/app/webapp"),
		ytdlp:      env("YTDLP_PATH", "yt-dlp"),
		maxProcs:   envInt("YTDLP_MAX_PROCS", 2),
		autoUpdate: env("YTDLP_AUTO_UPDATE", "true") == "true",
		castName:   env("CAST_NAME", "CouchTube"),
		cast:       env("CAST_ENABLED", "true") == "true",
	}

	if err := os.MkdirAll(filepath.Join(cfg.dataDir, "cache"), 0o755); err != nil {
		log.Fatalf("data dir: %v", err)
	}
	st, err := openStore(filepath.Join(cfg.dataDir, "state.json"))
	if err != nil {
		log.Fatalf("state: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	yt := newYTDLP(cfg.ytdlp, filepath.Join(cfg.dataDir, "cache", "yt-dlp"),
		filepath.Join(cfg.dataDir, "cookies.txt"), cfg.maxProcs)
	if cfg.autoUpdate {
		go yt.updateLoop(ctx)
	}

	s := newServer(cfg, st, yt)
	if cfg.cast {
		go s.cast.run()
	}
	srv := &http.Server{
		Addr:              cfg.addr,
		Handler:           s.handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()

	log.Printf("couchtube listening on %s", cfg.addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// healthcheck lets the container probe itself without shipping curl.
func healthcheck() int {
	addr := env("LISTEN_ADDR", ":8080")
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	}
	client := http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://" + addr + "/healthz")
	if err != nil || resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(key)); err == nil && v > 0 {
		return v
	}
	return def
}
