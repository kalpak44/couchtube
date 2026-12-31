# CouchTube

A self-hosted YouTube front end. One address serves two apps: a TV's browser
gets a remote-control app, the way you would open Lampa, and phones, tablets
and computers get a responsive web app. `?ui=tv` or `?ui=web` overrides the
guess, and the device remembers it.

- Home rows, search with suggestions, channels, subscriptions and history,
  shared by every TV and browser in the house
- A player built for the D-pad: Down brings up the controls on the progress
  bar, scrubbing shows a frame preview, and OK jumps there; chapters, quality,
  audio track, speed and captions menus, resume, an up-next queue and autoplay
- Up to 4K, and HDR10 on TVs that decode VP9 Profile 2. Videos always start
  at the best quality, on phones the best their screen can show, and step down
  only while they keep buffering
- Dubbed audio tracks, with a preferred language in Settings
- SponsorBlock: segments are skipped or marked on the seek bar, per category
- Two modes, YouTube and Music, switched at the top of the menu or page; each device
  remembers its last one, and `#/music` opens Music directly. A song switches to
  its video and back at the same second
- Music, like YouTube Music: its home shelves, search, albums, artists and
  playlists, audio-only playback that continues while you browse, a queue that
  runs on as a radio, shuffle and repeat, and lock-screen controls on phones.
  Signed in, it opens with your library: recently played, liked music, your
  playlists and artists
- Works with the LG Magic Remote pointer and wheel as well as the arrow keys

## Screenshots

![Home: a backdrop of the focused video above rows of recommendations](docs/screenshots/home.jpg)

| | |
| --- | --- |
| ![Scrubbing the progress bar with a frame preview and SponsorBlock segments](docs/screenshots/player.jpg) | ![Quality menu up to 2160p60](docs/screenshots/quality.jpg) |
| **Player** — Down opens the controls on the progress bar; scrub with a frame preview, SponsorBlock segments and chapters | **Quality** — up to 4K, HDR where the TV decodes it |
| ![Audio track menu listing the original and dubbed languages](docs/screenshots/audio-tracks.jpg) | ![Search results with suggestions](docs/screenshots/search.jpg) |
| **Audio tracks** — the original first, then every dubbed language | **Search** — suggestions as you type, recent searches |
| ![Channel page with subscribe button and videos](docs/screenshots/channel.jpg) | ![Settings: account, TV code, playback and SponsorBlock](docs/screenshots/settings.jpg) |
| **Channel** — subscribe, videos and live streams | **Settings** — account, TV code, playback and SponsorBlock |

## How it works

Signed in with the TV code, the server first asks YouTube's TV player for a
video, as SmartTube does. That request passes YouTube's bot check without
cookies, and gives every quality, HDR and each audio language as separate
streams, which the server describes as a DASH manifest and the browser plays
with Shaka Player. Its throttling parameter is solved with yt-dlp's own solver
in deno.

Videos whose stream URLs come scrambled need a TV PO token, which only a page on
youtube.com can get, so they, and everything played signed out, go through yt-dlp
as a short-lived subprocess, which is where the playback cookies are used. Its
formats play as DASH too where the player responses it saves give their byte
ranges, and as HLS with hls.js otherwise.

The server idles at about 20 MB. YouTube's stream URLs are locked to the
server's IP and send no CORS headers, so the server proxies manifests and
segments. The web app is plain JavaScript bundled for Chrome 68, the engine of
webOS 5.

yt-dlp updates itself at start and daily, because YouTube changes break older
releases within weeks.

## Run

```sh
docker run -d --name couchtube -p 8092:8080 -v couchtube:/data ghcr.io/kalpak44/couchtube:latest
```

Then open `http://<host>:8092` on the TV, go to **Settings → YouTube account → Sign in**
and approve the code at google.com/device on your phone. Signed in, most videos play
straight away, at every quality and audio language YouTube has.

| Variable | Default | Meaning |
| --- | --- | --- |
| `LISTEN_ADDR` | `:8080` | Listen address |
| `DATA_DIR` | `/data` | Subscriptions, history, settings and yt-dlp's cache |
| `YTDLP_MAX_PROCS` | `2` | yt-dlp processes allowed at once; each takes ~60 MB while it runs |
| `YTDLP_AUTO_UPDATE` | `true` | Update yt-dlp at start and daily |

`#/watch/<video id>` and `#/channel/<id or @handle>` open a video or channel directly.

### Optional: playback cookies

Some videos, often music and label uploads, still answer "Sign in to confirm you're
not a bot": YouTube scrambles their streams for the TV sign-in, so they go through
yt-dlp, which needs a signed-in browser session as a `cookies.txt`.

1. In Chrome, install [Get cookies.txt LOCALLY](https://chromewebstore.google.com/search/Get%20cookies.txt%20LOCALLY)
   (not the older "Get cookies.txt", pulled for stealing cookies) and allow it in
   Incognito under `chrome://extensions` → **Details**.
2. In an Incognito window, sign in at youtube.com, export the cookies as **Netscape**,
   and close the window: browsing on in it rotates the session.
3. On a phone or computer, upload the file under **Settings → Playback cookies**.

YouTube signs such sessions out after anything from hours to weeks; Settings then
says so, and a new export fixes it. A throwaway Google account is safer than your
main one.

## Develop

`web/` is the TV app, plain JavaScript for Chrome 68; `webapp/` is the phone and
desktop app, Preact, which shares the API, state and format modules in `web/src`.

```sh
cd web && npm ci && npm run watch
cd webapp && npm ci && npm run watch
cd server && DATA_DIR=../data WEB_DIR=../web/dist WEBAPP_DIR=../webapp/dist LISTEN_ADDR=:8080 go run .
```

The server needs `yt-dlp` and `deno` on the `PATH`.
