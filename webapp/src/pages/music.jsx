import { useEffect, useState } from 'preact/hooks';
import {
  cycleRepeat,
  jumpTo,
  musicApi,
  next,
  onMusic,
  playMusic,
  playable,
  prev,
  seekMusic,
  setShuffle,
  toggleMusic,
} from '../../../web/src/music.js';
import { fmtDuration } from '../../../web/src/util.js';
import { getAccount } from '../../../web/src/state.js';
import { smallArt } from '../../../web/src/art.js';
import { Artwork, Icon } from '../components.jsx';
import { navigate, setQueue, swap, useAsync } from '../lib.js';

const MUSIC_ICONS = {
  music: 'M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z',
  shuffle:
    'M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z',
  repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
  repeatOne: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z',
  prev: 'M6 6h2v12H6zm3.5 6l8.5 6V6z',
  next: 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z',
  play: 'M8 5v14l11-7z',
  pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
  down: 'M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z',
  movie: 'M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z',
};

export function MIcon({ name, size }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" width={size || 24} height={size || 24} aria-hidden="true">
      <path d={MUSIC_ICONS[name]} fill="currentColor" />
    </svg>
  );
}

export function Art({ src, round, wide }) {
  return <span class={'art' + (round ? ' round' : '') + (wide ? ' wide' : '')}>{src ? <Artwork src={src} /> : <MIcon name="music" />}</span>;
}

// Wash tints the page with an artwork's colours.
function Wash({ src }) {
  return <div class="now-backdrop" style={src ? { backgroundImage: 'url("' + smallArt(src) + '")' } : null} />;
}

export function useMusic() {
  const [s, setS] = useState(null);
  useEffect(() => onMusic((state) => setS({ ...state })), []);
  return s;
}

function open(items, i) {
  const it = items[i];
  if (playable(it)) playMusic(items, i);
  else navigate('/music/b/' + it.id);
}

function MusicCard({ items, i, wide }) {
  const it = items[i];
  return (
    <button class={'mcard' + (it.type === 'artist' ? ' artist' : '')} onClick={() => open(items, i)}>
      <Art src={it.thumb} round={it.type === 'artist'} wide={wide} />
      <span class="mcard-title">{it.title}</span>
      <span class="mcard-sub">{it.type === 'artist' ? 'Artist' : it.artist || it.subtitle || ''}</span>
    </button>
  );
}

function TrackList({ items, now }) {
  return (
    <div class="tracks">
      {items.map((it, i) =>
        playable(it) ? (
          <button key={it.id + i} class={'track' + (now && now.id === it.id ? ' now' : '')} onClick={() => open(items, i)}>
            <span class="track-n">{i + 1}</span>
            <Art src={it.thumb} />
            <span class="track-text">
              <span class="track-title">{it.title}</span>
              <span class="track-sub">{it.artist || it.subtitle || ''}</span>
            </span>
            <span class="track-time">{it.duration ? fmtDuration(it.duration) : ''}</span>
          </button>
        ) : null,
      )}
    </div>
  );
}

function isTrackShelf(sh) {
  return /songs/i.test(sh.title) && sh.items.every(playable);
}

function Shelves({ page, now }) {
  return page.shelves.map((sh) => {
    // Rows of music videos get wide tiles.
    const wide = sh.items.every((it) => it.type === 'video');
    return (
    <section class="row" key={sh.title}>
      <h2>{sh.title}</h2>
      {isTrackShelf(sh) ? (
        <TrackList items={sh.items} now={now} />
      ) : (
        <div class={'row-scroll music-scroll' + (wide ? ' wide' : '')}>
          {sh.items.map((_, i) => (
            <MusicCard key={i} items={sh.items} i={i} wide={wide} />
          ))}
        </div>
      )}
    </section>
    );
  });
}

// Loading keeps the page's shape while its shelves load.
function MusicSkeletons() {
  return [0, 1].map((n) => (
    <section class="row" key={n}>
      <h2>&nbsp;</h2>
      <div class="row-scroll music-scroll">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} class="mcard skeleton">
            <span class="art" />
            <span class="mcard-title">&nbsp;</span>
          </div>
        ))}
      </div>
    </section>
  ));
}

export function MusicPage({ q }) {
  const now = useMusic();
  const signedIn = getAccount().signedIn;
  const { data, error, loading } = useAsync(() => (q ? musicApi.search(q) : musicApi.homeWithLibrary(signedIn)), [q, signedIn]);
  return (
    <div class="page music-page">
      {q && <h1 class="page-title">Music for “{q}”</h1>}
      {loading && <MusicSkeletons />}
      {error && <div class="empty">{error}</div>}
      {data && (data.shelves.length ? <Shelves page={data} now={now && now.current} /> : <div class="empty">No music found</div>)}
    </div>
  );
}

export function MusicLibraryPage({ onSignIn }) {
  const now = useMusic();
  const signedIn = getAccount().signedIn;
  const { data, loading } = useAsync(() => (signedIn ? musicApi.libraryPage() : Promise.resolve([])), [signedIn]);
  return (
    <div class="page music-page">
      <h1 class="page-title">Library</h1>
      {!signedIn && (
        <div class="empty">
          <p>Sign in to see your playlists, artists and liked music.</p>
          <button class="btn primary" onClick={onSignIn}>
            <Icon name="person" size={18} /> Sign in
          </button>
        </div>
      )}
      {signedIn && loading && <MusicSkeletons />}
      {signedIn && data && (data.length ? <Shelves page={{ shelves: data }} now={now && now.current} /> : <div class="empty">Your library is empty or could not be reached</div>)}
    </div>
  );
}

export function CollectionPage({ id }) {
  const now = useMusic();
  const { data, error, loading } = useAsync(() => musicApi.browse(id), [id]);
  if (loading) return <div class="page"><div class="empty">Loading…</div></div>;
  if (error) return <div class="page"><div class="empty">{error}</div></div>;
  const trackShelf = data.shelves.find(isTrackShelf);
  const songs = trackShelf ? trackShelf.items : data.shelves.reduce((all, sh) => all.concat(sh.items.filter(playable)), []);
  return (
    <div class="page music-page">
      <Wash src={data.thumb} />
      <div class="coll-head">
        <Art src={data.thumb} round={id.indexOf('UC') === 0} />
        <div class="coll-info">
          <h1>{data.title}</h1>
          {data.subtitle && <div class="muted">{data.subtitle}</div>}
          {data.description && <p class="coll-desc">{data.description}</p>}
          {songs.length > 0 && (
            <div class="row-buttons left">
              <button class="btn primary" onClick={() => playMusic(songs, 0)}>
                <MIcon name="play" size={18} /> Play
              </button>
              <button class="btn" onClick={() => playMusic(songs, Math.floor(Math.random() * songs.length), { shuffle: true })}>
                <MIcon name="shuffle" size={18} /> Shuffle
              </button>
            </div>
          )}
        </div>
      </div>
      <Shelves page={data} now={now && now.current} />
    </div>
  );
}

function Controls({ s, big }) {
  return (
    <div class={'controls' + (big ? ' big' : '')}>
      {big && (
        <button class={'icon-btn' + (s.shuffle ? ' on' : '')} onClick={() => setShuffle(!s.shuffle)} aria-label="Shuffle">
          <MIcon name="shuffle" />
        </button>
      )}
      <button class="icon-btn" onClick={() => prev()} aria-label="Previous">
        <MIcon name="prev" size={big ? 36 : 24} />
      </button>
      <button class="icon-btn play" onClick={() => toggleMusic()} aria-label={s.playing ? 'Pause' : 'Play'}>
        <MIcon name={s.playing ? 'pause' : 'play'} size={big ? 40 : 28} />
      </button>
      <button class="icon-btn" onClick={() => next()} aria-label="Next">
        <MIcon name="next" size={big ? 36 : 24} />
      </button>
      {big && (
        <button class={'icon-btn' + (s.repeat !== 'off' ? ' on' : '')} onClick={() => cycleRepeat()} aria-label="Repeat">
          <MIcon name={s.repeat === 'one' ? 'repeatOne' : 'repeat'} />
        </button>
      )}
    </div>
  );
}

// MiniPlayer stays above the page while music plays; tapping it opens Now Playing.
export function MiniPlayer() {
  const s = useMusic();
  if (!s || !s.current) return null;
  const d = s.duration || s.current.duration || 0;
  return (
    <div class="mini-player">
      <div class="mini-progress" style={{ width: d ? (s.time / d) * 100 + '%' : 0 }} />
      <a class="mini-info" href="#/music/now">
        <Art src={s.current.thumb} />
        <span class="track-text">
          <span class="track-title">{s.current.title}</span>
          <span class="track-sub">{s.current.artist || s.current.subtitle || ''}</span>
        </span>
      </a>
      <Controls s={s} />
    </div>
  );
}

// openVideo plays the song's video from the same second, with the queue behind
// it; the watch page's Song button comes back.
function openVideo(s) {
  setQueue(s.queue.map((it) => ({ id: it.id, title: it.title, channel: it.artist, duration: it.duration })), s.index);
  swap('/watch/' + s.current.id + '?song=1&t=' + Math.floor(s.time));
}

export function NowPlayingPage() {
  const s = useMusic();
  if (!s || !s.current) {
    return (
      <div class="page">
        <div class="empty">Nothing is playing. Pick something in Music.</div>
      </div>
    );
  }
  const cur = s.current;
  const d = s.duration || cur.duration || 0;
  return (
    <div class="now-page">
      <Wash src={cur.thumb} />
      <div class="now-main">
        <button class="icon-btn now-close" onClick={() => history.back()} aria-label="Close">
          <MIcon name="down" size={32} />
        </button>
        <div class="modes now-modes">
          <span class="on">
            <MIcon name="music" size={18} /> <span>Song</span>
          </span>
          <button onClick={() => openVideo(s)}>
            <MIcon name="movie" size={18} /> <span>Video</span>
          </button>
        </div>
        <Art src={cur.thumb} wide={cur.type === 'video'} />
        <div class="now-text">
          <h1>{cur.title}</h1>
          <div class="muted">
            {cur.artistId ? <a href={'#/music/b/' + cur.artistId}>{cur.artist}</a> : cur.artist || cur.subtitle}
            {cur.album ? ' • ' : ''}
            {cur.albumId ? <a href={'#/music/b/' + cur.albumId}>{cur.album}</a> : cur.album}
          </div>
        </div>
        <input
          class="now-seek"
          type="range"
          min="0"
          max={d || 1}
          step="1"
          value={s.time}
          onInput={(e) => seekMusic(parseFloat(e.currentTarget.value))}
          style={{ '--p': d ? (s.time / d) * 100 + '%' : '0%' }}
        />
        <div class="now-times">
          <span>{fmtDuration(s.time)}</span>
          <span>{d ? fmtDuration(d) : ''}</span>
        </div>
        <Controls s={s} big />
      </div>
      <div class="now-queue">
        <h2>Up next</h2>
        <div class="tracks">
          {s.queue.map((it, i) =>
            i < s.index ? null : (
              <button key={it.id + i} class={'track' + (i === s.index ? ' now' : '')} onClick={() => jumpTo(i)}>
                <Art src={it.thumb} />
                <span class="track-text">
                  <span class="track-title">{it.title}</span>
                  <span class="track-sub">{it.artist || it.subtitle || ''}</span>
                </span>
                <span class="track-time">{it.duration ? fmtDuration(it.duration) : ''}</span>
              </button>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

export { Icon };
