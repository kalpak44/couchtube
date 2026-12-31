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
- Up to 4K, and HDR10 on TVs that decode VP9 Profile 2. The TV app always starts
  at the best quality and lowers it only while a video keeps buffering
- Dubbed audio tracks, with a preferred language in Settings
- SponsorBlock: segments are skipped or marked on the seek bar, per category
- Two modes on the TV, YouTube and Music, switched at the top of the menu; the TV
  remembers the last one, and `#/music` opens Music directly. A song switches to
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

Then open `http://<host>:8092` on the TV.

| Variable | Default | Meaning |
| --- | --- | --- |
| `LISTEN_ADDR` | `:8080` | Listen address |
| `DATA_DIR` | `/data` | Subscriptions, history, settings and yt-dlp's cache |
| `YTDLP_MAX_PROCS` | `2` | yt-dlp processes allowed at once; each takes ~60 MB while it runs |
| `YTDLP_AUTO_UPDATE` | `true` | Update yt-dlp at start and daily |

`#/watch/<video id>` and `#/channel/<id or @handle>` open a video or channel directly.

### "Sign in to confirm you're not a bot"

YouTube asks this of server IPs it distrusts, and yt-dlp then needs a signed-in browser
session, uploaded as a `cookies.txt`:

1. Install [Get cookies.txt LOCALLY](https://chromewebstore.google.com/search/Get%20cookies.txt%20LOCALLY)
   from the Chrome Web Store. It is open source and keeps the cookies on your machine.
   Avoid the older extension called just "Get cookies.txt", which was pulled for
   stealing cookies.
2. Allow it in Incognito: open `chrome://extensions`, then the extension's **Details**,
   and turn on **Allow in Incognito**.
3. Open an Incognito window (⇧⌘N, or Ctrl+Shift+N) and sign in at youtube.com. Play any
   video for a second so the session is fully set up.
4. Click the extension's icon, keep the format as **Netscape**, and click **Export**. It
   saves a file like `www.youtube.com_cookies.txt`.
5. Close the Incognito window. Browsing on in it makes YouTube rotate the session, and
   the exported cookies stop working.
6. Open CouchTube on a phone or computer, go to **Settings → Playback cookies**, click
   **Upload** and pick that file.

yt-dlp keeps the session fresh from then on. A throwaway Google account is safer than
your main one, since YouTube can flag accounts used this way.

## Develop

`web/` is the TV app, plain JavaScript for Chrome 68; `webapp/` is the phone and
desktop app, Preact, which shares the API, state and format modules in `web/src`.

```sh
cd web && npm ci && npm run watch
cd webapp && npm ci && npm run watch
cd server && DATA_DIR=../data WEB_DIR=../web/dist WEBAPP_DIR=../webapp/dist LISTEN_ADDR=:8080 go run .
```

The server needs `yt-dlp` and `deno` on the `PATH`.
