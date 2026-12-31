import { h, clear, icon } from '../dom.js';
import { currentFocus, focus } from '../nav.js';
import { ambient, artImg } from '../art.js';
import { musicApi, playMusic, playable } from '../music.js';
import { openNowPlaying } from '../nowplaying.js';
import { openAccount } from '../account.js';
import { button } from '../ui.js';
import { debounce, fmtDuration } from '../util.js';
import { api } from '../api.js';
import { getAccount } from '../state.js';

// Tile heights in rem, the same as in styles.css.
const TILE = 16;
const TILE_LEAD = 20;

// A square card for albums, playlists and songs; artists get a round one and
// rows of music videos wide ones.
function musicCard(item, opts) {
  const height = opts.lead ? TILE_LEAD : TILE;
  const cls = (item.type === 'artist' ? ' round' : '') + (opts.wide ? ' wide' : '') + (opts.lead ? ' lead' : '');
  return h(
    'div',
    { class: 'mcard focusable' + cls, onActivate: opts.onActivate, onFocus: opts.onFocus },
    h('div', { class: 'mcard-art' }, item.thumb ? artImg(item.thumb, opts.wide ? (height * 16) / 9 : height) : icon('music')),
    h('div', { class: 'mcard-title' }, item.title),
    h('div', { class: 'mcard-sub' }, item.type === 'artist' ? 'Artist' : item.artist || item.subtitle || ''),
  );
}

function activate(ctx, items, i) {
  const it = items[i];
  if (playable(it)) {
    playMusic(items, i);
    openNowPlaying(ctx);
  } else {
    ctx.open(collectionScreen(ctx, it.id));
  }
}

function shelfRow(ctx, shelf, onFocus, lead) {
  const track = h('div', { class: 'track' });
  const wide = shelf.items.every((it) => it.type === 'video');
  shelf.items.forEach((it, i) =>
    track.appendChild(musicCard(it, { lead, wide, onActivate: () => activate(ctx, shelf.items, i), onFocus: () => onFocus(it) })),
  );
  return h('section', { class: 'row mrow', dataset: { group: 'row' } }, h('h2', { class: 'row-title' }, shelf.title), h('div', { class: 'row-viewport' }, track));
}

// A song list reads better as numbered rows than as cards.
function trackList(ctx, shelf, onFocus) {
  const list = h('div', { class: 'tracklist', dataset: { group: 'tracks' } });
  shelf.items.forEach((it, i) => {
    if (!playable(it)) return;
    list.appendChild(
      h(
        'div',
        { class: 'trackrow focusable', onActivate: () => activate(ctx, shelf.items, i), onFocus: onFocus ? () => onFocus(it) : null },
        h('span', { class: 'track-n' }, String(i + 1)),
        it.thumb ? artImg(it.thumb, 3.5, 'track-art') : h('span', { class: 'track-art' }),
        h('span', { class: 'track-text' }, h('span', { class: 'track-title' }, it.title), h('span', { class: 'track-sub' }, it.artist || it.subtitle || '')),
        h('span', { class: 'track-time' }, it.duration ? fmtDuration(it.duration) : ''),
      ),
    );
  });
  return h('section', { class: 'row' }, h('h2', { class: 'row-title' }, shelf.title), list);
}

function isTrackShelf(shelf) {
  return /songs/i.test(shelf.title) && shelf.items.every((it) => playable(it));
}

// placeholders hold the page's shape, and the focus, while shelves load.
function placeholders() {
  const row = (lead) => {
    const track = h('div', { class: 'track' });
    for (let i = 0; i < 8; i++) {
      track.appendChild(h('div', { class: 'mcard skeleton focusable' + (lead ? ' lead' : '') }, h('div', { class: 'mcard-art' }), h('div', { class: 'mcard-title' })));
    }
    return h('section', { class: 'row mrow', dataset: { group: 'row' } }, h('h2', { class: 'row-title' }, '\u00a0'), h('div', { class: 'row-viewport' }, track));
  };
  return [row(true), row(false)];
}

// page is a music screen: its content over a wash of the focused artwork.
function page(children, scroll) {
  const wash = ambient();
  const body = h('div', { class: 'scroller screen-body', dataset: scroll ? { scroll } : {} }, children);
  const el = h('div', { class: 'screen music', dataset: { group: 'screen' } }, wash.el, body);
  return { el, onFocus: debounce((item) => wash.set(item.thumb), 200), wash };
}

// fill replaces the placeholders with a loaded page, and moves the focus to it
// unless the user has gone elsewhere meanwhile.
async function fill(shelves, load, render) {
  clear(shelves);
  placeholders().forEach((p) => shelves.appendChild(p));
  let out;
  try {
    out = render(await load());
  } catch (e) {
    out = [h('div', { class: 'empty' }, e.message)];
  }
  const held = shelves.contains(currentFocus());
  clear(shelves);
  out.forEach((el) => shelves.appendChild(el));
  const first = shelves.querySelector('.focusable');
  if (held && first) focus(first);
}

const firstIn = (el) => () => el.querySelector('.focusable');

export function musicHomeScreen(ctx) {
  const shelves = h('div', { class: 'mshelves' });
  const p = page([shelves], 'row');
  fill(
    shelves,
    () => musicApi.homeWithLibrary(getAccount().signedIn),
    (res) => (res.shelves.length ? res.shelves.map((sh, i) => shelfRow(ctx, sh, p.onFocus, i === 0)) : [h('div', { class: 'empty' }, 'Nothing here yet')]),
  );
  return { el: p.el, initialFocus: firstIn(shelves) };
}

// The library puts playlists, albums and artists ahead of the songs.
const LIBRARY_ORDER = ['Your playlists', 'Saved albums', 'Your artists', 'Recently played', 'Liked music'];

export function musicLibraryScreen(ctx) {
  const shelves = h('div', { class: 'mshelves' });
  const p = page([h('div', { class: 'screen-head' }, h('h1', null, icon('library'), 'Library')), shelves]);
  if (getAccount().signedIn) {
    fill(
      shelves,
      () => musicApi.library(),
      (list) =>
        list.length
          ? list
              .slice()
              .sort((a, b) => LIBRARY_ORDER.indexOf(a.title) - LIBRARY_ORDER.indexOf(b.title))
              .map((sh) => (sh.title === 'Liked music' ? trackList(ctx, sh, p.onFocus) : shelfRow(ctx, sh, p.onFocus)))
          : [h('div', { class: 'empty' }, 'Your library is empty or could not be reached')],
    );
  } else {
    shelves.appendChild(
      h('div', { class: 'empty' }, h('p', null, 'Sign in to see your playlists, artists and liked music.'), button('Sign in', 'person', () => openAccount(), 'primary')),
    );
  }
  return { el: p.el, initialFocus: firstIn(shelves) };
}

export function musicSearchScreen(ctx) {
  const input = h('input', {
    class: 'search-input focusable',
    type: 'search',
    placeholder: 'Search songs, albums and artists',
    autocomplete: 'off',
    onActivate: () => {
      if (document.activeElement !== input) input.focus();
      else submit(input.value);
    },
  });
  const chipsTrack = h('div', { class: 'track' });
  const chips = h('div', { class: 'chips row', dataset: { group: 'chips' } }, h('div', { class: 'row-viewport' }, chipsTrack));
  const shelves = h('div', { class: 'mshelves' });
  const p = page([h('div', { class: 'search-bar' }, icon('search'), input), chips, shelves]);
  let latest = '';

  async function submit(q) {
    q = (q || '').trim();
    if (!q) return;
    latest = q;
    input.value = q;
    input.blur();
    clear(chipsTrack);
    const done = fill(
      shelves,
      () => musicApi.search(q),
      (res) => {
        // A slower, earlier search must not replace this one.
        if (latest !== q) return Array.prototype.slice.call(shelves.children);
        if (!res.shelves.length) return [h('div', { class: 'empty' }, 'No music found')];
        return res.shelves.map((sh) => (isTrackShelf(sh) ? trackList(ctx, sh, p.onFocus) : shelfRow(ctx, sh, p.onFocus)));
      },
    );
    focus(shelves.querySelector('.focusable'));
    await done;
    if (!currentFocus().isConnected) focus(input);
  }

  input.addEventListener(
    'input',
    debounce(async () => {
      const q = input.value.trim();
      clear(chipsTrack);
      chipsTrack.style.transform = '';
      if (!q) return;
      const list = await api.suggest(q).catch(() => []);
      if (input.value.trim() !== q || latest === q) return;
      list.slice(0, 8).forEach((s) => chipsTrack.appendChild(h('div', { class: 'chip focusable', onActivate: () => submit(s) }, s)));
    }, 250),
  );

  return { el: p.el, initialFocus: () => input };
}

// collectionScreen is an album, a playlist or an artist.
export function collectionScreen(ctx, id) {
  const art = h('div', { class: 'coll-art' });
  const title = h('h1', { class: 'coll-title' }, '…');
  const sub = h('div', { class: 'coll-sub' });
  const desc = h('div', { class: 'coll-desc' });
  let songs = [];
  const playBtn = h('div', { class: 'btn focusable primary', onActivate: () => songs.length && (playMusic(songs, 0), openNowPlaying(ctx)) }, icon('play'), h('span', null, 'Play'));
  const shuffleBtn = h('div', { class: 'btn focusable', onActivate: () => songs.length && (playMusic(songs, Math.floor(Math.random() * songs.length), { shuffle: true }), openNowPlaying(ctx)) }, icon('shuffle'), h('span', null, 'Shuffle'));
  const shelves = h('div', { class: 'mshelves' });
  const { el, wash } = page([
    h('div', { class: 'coll-head' }, art, h('div', { class: 'coll-info' }, title, sub, desc, h('div', { class: 'coll-buttons', dataset: { group: 'buttons' } }, playBtn, shuffleBtn))),
    shelves,
  ]);
  // The page keeps its own artwork's colours, whatever is focused.
  const still = () => {};

  musicApi
    .browse(id)
    .then((res) => {
      title.textContent = res.title || '';
      sub.textContent = res.subtitle || '';
      desc.textContent = res.description || '';
      if (id.indexOf('UC') === 0) art.classList.add('round');
      wash.set(res.thumb);
      if (res.thumb) art.appendChild(artImg(res.thumb, 22));
      const trackShelf = res.shelves.filter(isTrackShelf)[0];
      songs = trackShelf ? trackShelf.items : res.shelves.reduce((all, sh) => all.concat(sh.items.filter(playable)), []);
      res.shelves.forEach((sh) => shelves.appendChild(isTrackShelf(sh) ? trackList(ctx, sh) : shelfRow(ctx, sh, still)));
      if (!songs.length) {
        playBtn.classList.add('disabled');
        shuffleBtn.classList.add('disabled');
      }
      focus(songs.length ? playBtn : shelves.querySelector('.focusable') || playBtn);
    })
    .catch((e) => {
      title.textContent = e.message;
    });

  return {
    el,
    initialFocus() {
      return playBtn;
    },
  };
}
