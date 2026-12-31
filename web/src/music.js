import Hls from 'hls.js';

// The music engine both apps share: one audio element that keeps playing while
// the user browses, a queue that grows into a radio of similar songs, shuffle,
// repeat, and the phone's lock-screen controls. UIs subscribe with onMusic.

const listeners = [];
const state = {
  queue: [],
  index: -1,
  current: null,
  playing: false,
  loading: false,
  time: 0,
  duration: 0,
  shuffle: false,
  repeat: 'off', // off, all, one
  error: '',
};
let audio = null;
let hls = null;
// direct is true while the song plays from an audio-only stream rather than HLS.
let direct = false;
let extending = false;

function emit() {
  listeners.forEach((fn) => fn(state));
}

export function onMusic(fn) {
  listeners.push(fn);
  fn(state);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

export function musicState() {
  return state;
}

export function playable(item) {
  return item && (item.type === 'song' || item.type === 'video') && item.id;
}

function element() {
  if (audio) return audio;
  audio = document.createElement('audio');
  audio.preload = 'auto';
  audio.style.display = 'none';
  document.body.appendChild(audio);
  audio.addEventListener('playing', () => {
    state.playing = true;
    state.loading = false;
    emit();
  });
  audio.addEventListener('pause', () => {
    state.playing = false;
    emit();
  });
  audio.addEventListener('waiting', () => {
    state.loading = true;
    emit();
  });
  audio.addEventListener('timeupdate', () => {
    state.time = audio.currentTime;
    state.duration = isFinite(audio.duration) ? audio.duration : (state.current && state.current.duration) || 0;
    emit();
  });
  audio.addEventListener('ended', () => {
    if (state.repeat === 'one') {
      audio.currentTime = 0;
      audio.play().catch(() => {});
    } else {
      next(true);
    }
  });
  audio.addEventListener('error', () => {
    // A direct stream that fails gets one more try over HLS before skipping.
    if (direct && state.current) {
      direct = false;
      attachHLS(audio, state.current.id);
      audio.play().catch(() => {});
      return;
    }
    state.error = 'Could not play this song';
    state.loading = false;
    emit();
    setTimeout(() => next(true), 1500);
  });
  return audio;
}

// audioCodec is the audio-only stream this browser plays: Opus where WebM Opus
// is supported, since it sounds best, else AAC.
function audioCodec(a) {
  if (a.canPlayType('audio/webm; codecs="opus"')) return 'opus';
  if (a.canPlayType('audio/mp4; codecs="mp4a.40.2"')) return 'aac';
  return '';
}

function attachHLS(a, id) {
  if (hls) {
    hls.destroy();
    hls = null;
  }
  const src = '/api/audio/' + id + '/index.m3u8';
  if (Hls.isSupported()) {
    hls = new Hls({ maxBufferLength: 60, backBufferLength: 30 });
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (d.fatal) a.dispatchEvent(new Event('error'));
    });
    hls.loadSource(src);
    hls.attachMedia(a);
  } else {
    a.src = src;
  }
}

function load() {
  const it = state.queue[state.index];
  if (!it) return;
  const a = element();
  state.current = it;
  state.time = 0;
  state.duration = it.duration || 0;
  state.loading = true;
  state.error = '';
  if (hls) {
    hls.destroy();
    hls = null;
  }
  const codec = audioCodec(a);
  direct = !!codec;
  if (direct) a.src = '/api/audio/' + it.id + '/' + codec;
  else attachHLS(a, it.id);
  a.play().catch(() => {
    state.loading = false;
    emit();
  });
  mediaSession(it);
  emit();
  extend();
}

// extend appends YouTube Music's radio for the playing song once the queue
// runs low, so playback never just stops.
async function extend() {
  if (extending || state.index < state.queue.length - 3 || !state.current) return;
  extending = true;
  try {
    const res = await fetch('/api/music/radio/' + state.current.id);
    if (!res.ok) return;
    const items = await res.json();
    const have = {};
    state.queue.forEach((q) => (have[q.id] = true));
    const fresh = items.filter((it) => playable(it) && !have[it.id]);
    state.queue = state.queue.concat(state.shuffle ? shuffled(fresh) : fresh);
    emit();
  } catch (e) {
    // The queue simply ends.
  } finally {
    extending = false;
  }
}

function shuffled(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = out[i];
    out[i] = out[j];
    out[j] = t;
  }
  return out;
}

export function playMusic(items, index, opts) {
  opts = opts || {};
  const list = items.filter(playable);
  let start = list.indexOf(items[index]);
  if (start < 0) start = 0;
  if (opts.shuffle) {
    const first = list[start];
    const rest = shuffled(list.filter((_, i) => i !== start));
    state.queue = [first].concat(rest);
    state.index = 0;
  } else {
    state.queue = list;
    state.index = start;
  }
  state.shuffle = !!opts.shuffle;
  window.dispatchEvent(new CustomEvent('ct:music-start'));
  load();
}

export function jumpTo(i) {
  if (i < 0 || i >= state.queue.length) return;
  state.index = i;
  load();
}

// resumeSong picks a song up at a position, after its video played.
export function resumeSong(item, t) {
  let i = -1;
  state.queue.forEach((q, n) => {
    if (i < 0 && q.id === item.id) i = n;
  });
  if (i < 0) {
    state.queue = [item];
    i = 0;
  }
  const a = element();
  if (i === state.index && state.current && state.current.id === item.id && a.readyState) {
    a.currentTime = t;
    a.play().catch(() => {});
    return;
  }
  state.index = i;
  load();
  const seek = () => {
    if (state.current && state.current.id === item.id) a.currentTime = t;
  };
  a.addEventListener('loadedmetadata', seek, { once: true });
}

export function next(auto) {
  if (state.index < state.queue.length - 1) {
    state.index++;
    load();
  } else if (state.repeat === 'all' && state.queue.length) {
    state.index = 0;
    load();
  } else if (!auto) {
    extend();
  }
}

export function prev() {
  const a = element();
  if (a.currentTime > 3 || state.index === 0) {
    a.currentTime = 0;
    return;
  }
  state.index--;
  load();
}

export function toggleMusic() {
  const a = element();
  if (!state.current) return;
  if (a.paused) a.play().catch(() => {});
  else a.pause();
}

export function pauseMusic() {
  if (audio && !audio.paused) audio.pause();
}

export function seekMusic(t) {
  const a = element();
  a.currentTime = Math.max(0, Math.min(t, (state.duration || a.duration || t) - 0.5));
}

export function setShuffle(on) {
  state.shuffle = on;
  if (on) {
    const done = state.queue.slice(0, state.index + 1);
    state.queue = done.concat(shuffled(state.queue.slice(state.index + 1)));
  }
  emit();
}

export function cycleRepeat() {
  state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
  emit();
}

export function stopMusic() {
  pauseMusic();
  if (hls) hls.destroy();
  hls = null;
  state.current = null;
  state.queue = [];
  state.index = -1;
  emit();
}

// The phone's lock screen and headset buttons drive the same engine.
function mediaSession(it) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: it.title,
      artist: it.artist || it.subtitle || '',
      album: it.album || '',
      artwork: it.thumb ? [{ src: it.thumb, sizes: '544x544', type: 'image/jpeg' }] : [],
    });
    navigator.mediaSession.setActionHandler('play', () => toggleMusic());
    navigator.mediaSession.setActionHandler('pause', () => toggleMusic());
    navigator.mediaSession.setActionHandler('previoustrack', () => prev());
    navigator.mediaSession.setActionHandler('nexttrack', () => next());
    navigator.mediaSession.setActionHandler('seekto', (d) => seekMusic(d.seekTime));
  } catch (e) {
    // Older browsers lack some actions.
  }
}

// The library puts playlists, albums and artists ahead of the songs.
const LIBRARY_ORDER = ['Your playlists', 'Saved albums', 'Your artists', 'Recently played', 'Liked music'];

export const musicApi = {
  home: () => fetch('/api/music/home').then(json),
  // The signed-in account's library; empty when signed out.
  library: () => fetch('/api/music/library').then((res) => (res.ok ? res.json() : [])).catch(() => []),
  // The same shelves in the order the Library page shows them.
  libraryPage: () => musicApi.library().then((list) => list.slice().sort((a, b) => LIBRARY_ORDER.indexOf(a.title) - LIBRARY_ORDER.indexOf(b.title))),
  // Library shelves first, then YouTube Music's own.
  homeWithLibrary: (signedIn) =>
    Promise.all([signedIn ? musicApi.library() : Promise.resolve([]), musicApi.home()]).then(([lib, home]) => ({
      title: home.title,
      shelves: lib.concat(home.shelves),
    })),
  search: (q) => fetch('/api/music/search?q=' + encodeURIComponent(q)).then(json),
  browse: (id) => fetch('/api/music/browse/' + encodeURIComponent(id)).then(json),
};

async function json(res) {
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.error) || 'Request failed (' + res.status + ')');
  return data;
}
