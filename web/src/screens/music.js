import { h, clear, icon } from '../dom.js';
import { focus } from '../nav.js';
import { fallbackArt, musicApi, playMusic, playable } from '../music.js';
import { openNowPlaying } from '../nowplaying.js';
import { toast } from '../ui.js';
import { debounce, fmtDuration } from '../util.js';
import { api } from '../api.js';
import { getAccount } from '../state.js';

// artImg falls back to the always-present small thumbnail when a video has no hq720.
export function artImg(src, cls) {
  const img = h('img', { src, alt: '', class: cls || null });
  img.onerror = () => {
    img.src = fallbackArt(img.src);
  };
  return img;
}

// A square card for albums, playlists and songs; artists get a round one.
function musicCard(item, onActivate) {
  return h(
    'div',
    { class: 'mcard focusable' + (item.type === 'artist' ? ' round' : ''), onActivate },
    h('div', { class: 'mcard-art' }, item.thumb ? artImg(item.thumb) : icon('music')),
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

function shelfRow(ctx, shelf) {
  const track = h('div', { class: 'track' });
  shelf.items.forEach((it, i) => track.appendChild(musicCard(it, () => activate(ctx, shelf.items, i))));
  return h('section', { class: 'row mrow', dataset: { group: 'row' } }, h('h2', { class: 'row-title' }, shelf.title), h('div', { class: 'row-viewport' }, track));
}

// A song list reads better as numbered rows than as cards.
function trackList(ctx, shelf) {
  const list = h('div', { class: 'tracklist', dataset: { group: 'tracks' } });
  shelf.items.forEach((it, i) => {
    if (!playable(it)) return;
    list.appendChild(
      h(
        'div',
        { class: 'trackrow focusable', onActivate: () => activate(ctx, shelf.items, i) },
        h('span', { class: 'track-n' }, String(i + 1)),
        it.thumb ? artImg(it.thumb, 'track-art') : h('span', { class: 'track-art' }),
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

export function musicScreen(ctx) {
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
  const body = h('div', { class: 'scroller screen-body' }, h('div', { class: 'search-bar' }, icon('music'), input), chips, shelves);
  const el = h('div', { class: 'screen music', dataset: { group: 'screen' } }, body);

  function render(page, emptyText) {
    clear(shelves);
    if (!page.shelves.length) shelves.appendChild(h('div', { class: 'empty' }, emptyText || 'Nothing found'));
    page.shelves.forEach((sh) => shelves.appendChild(isTrackShelf(sh) ? trackList(ctx, sh) : shelfRow(ctx, sh)));
  }

  async function loadHome() {
    shelves.appendChild(h('div', { class: 'empty' }, 'Loading…'));
    try {
      render(await musicApi.homeWithLibrary(getAccount().signedIn));
      // Land on the first shelf unless the user has moved off the search box.
      const first = shelves.querySelector('.focusable');
      const cur = document.querySelector('.focused');
      if (first && (!cur || cur === input || !el.contains(cur)) && document.activeElement !== input) focus(first);
    } catch (e) {
      clear(shelves);
      shelves.appendChild(h('div', { class: 'empty' }, e.message));
    }
  }

  async function submit(q) {
    q = (q || '').trim();
    if (!q) return;
    input.value = q;
    input.blur();
    clear(chipsTrack);
    clear(shelves);
    shelves.appendChild(h('div', { class: 'empty' }, 'Searching…'));
    try {
      render(await musicApi.search(q), 'No music found');
      const first = shelves.querySelector('.focusable');
      if (first) focus(first);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  input.addEventListener(
    'input',
    debounce(async () => {
      const q = input.value.trim();
      clear(chipsTrack);
      chipsTrack.style.transform = '';
      if (!q) return;
      const list = await api.suggest(q).catch(() => []);
      if (input.value.trim() !== q) return;
      list.slice(0, 8).forEach((s) => chipsTrack.appendChild(h('div', { class: 'chip focusable', onActivate: () => submit(s) }, s)));
    }, 250),
  );

  loadHome();
  return {
    el,
    initialFocus() {
      return shelves.querySelector('.focusable') || input;
    },
  };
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
  const el = h(
    'div',
    { class: 'screen music', dataset: { group: 'screen' } },
    h(
      'div',
      { class: 'scroller screen-body' },
      h('div', { class: 'coll-head' }, art, h('div', { class: 'coll-info' }, title, sub, desc, h('div', { class: 'coll-buttons', dataset: { group: 'buttons' } }, playBtn, shuffleBtn))),
      shelves,
    ),
  );

  musicApi
    .browse(id)
    .then((page) => {
      title.textContent = page.title || '';
      sub.textContent = page.subtitle || '';
      desc.textContent = page.description || '';
      if (id.indexOf('UC') === 0) art.classList.add('round');
      if (page.thumb) art.appendChild(h('img', { src: page.thumb, alt: '' }));
      const trackShelf = page.shelves.filter(isTrackShelf)[0];
      songs = trackShelf ? trackShelf.items : page.shelves.reduce((all, sh) => all.concat(sh.items.filter(playable)), []);
      page.shelves.forEach((sh) => shelves.appendChild(isTrackShelf(sh) ? trackList(ctx, sh) : shelfRow(ctx, sh)));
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
