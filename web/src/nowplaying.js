import { h, clear, icon, setIcon } from './dom.js';
import { currentFocus, focus, popLayer, pushLayer } from './nav.js';
import { cycleRepeat, jumpTo, musicState, next, onMusic, prev, resumeSong, seekMusic, setShuffle, toggleMusic } from './music.js';
import { fmtDuration } from './util.js';
import { ambient, artImg, videoArt } from './art.js';

let open = null;

// openNowPlaying shows the playing song full screen. Back returns to browsing
// while the music plays on.
export function openNowPlaying(ctx) {
  if (open) return;
  const wash = ambient();
  const art = h('div', { class: 'np-art' });
  const title = h('div', { class: 'np-title' });
  const artist = h('div', { class: 'np-artist' });
  const album = h('div', { class: 'np-album' });
  const played = h('div', { class: 'sb-played' });
  const timeNow = h('span');
  const timeEnd = h('span');
  const bar = h(
    'div',
    { class: 'seekbar np-bar focusable', onActivate: () => toggleMusic() },
    h('div', { class: 'sb-track' }, played),
  );
  const btn = (name, label, fn) => {
    const ic = icon(name);
    const el = h('div', { class: 'pbtn focusable', onActivate: fn }, ic, h('span', { class: 'pbtn-label' }, label));
    el.__icon = ic;
    return el;
  };
  const shuffleBtn = btn('shuffle', 'Shuffle', () => setShuffle(!musicState().shuffle));
  const prevBtn = btn('prev', 'Previous', () => prev());
  const playBtn = btn('pause', 'Pause', () => toggleMusic());
  playBtn.classList.add('np-play');
  const nextBtn = btn('next', 'Next', () => next());
  const repeatBtn = btn('repeat', 'Repeat', () => cycleRepeat());
  // Song and Video switch in place, as in YouTube Music: the video takes over
  // the queue at the same second, and its Song button hands both back.
  const videoTab = h('div', { class: 'np-tab focusable', onActivate: () => openVideo() }, icon('movie'), 'Video');
  const tabs = h('div', { class: 'np-tabs' }, h('div', { class: 'np-tab selected' }, icon('music'), 'Song'), videoTab);
  function openVideo() {
    const s = musicState();
    if (!s.current) return;
    const { time, index } = s;
    const videos = s.queue.map((it) => ({ id: it.id, title: it.title, channel: it.artist }));
    close();
    ctx.play(videos, index, {
      start: time,
      onSong: (it, t) => {
        resumeSong({ type: 'song', id: it.id, title: it.title, artist: it.channel, thumb: videoArt(it.id) }, t);
        openNowPlaying(ctx);
      },
    });
  }
  const queue = h('div', { class: 'np-queue', dataset: { group: 'queue' } });
  const el = h(
    'div',
    { class: 'nowplaying' },
    wash.el,
    h(
      'div',
      { class: 'np-main' },
      tabs,
      art,
      h(
        'div',
        { class: 'np-info' },
        title,
        artist,
        album,
        bar,
        h('div', { class: 'np-times' }, timeNow, timeEnd),
        h('div', { class: 'np-buttons', dataset: { group: 'buttons' } }, shuffleBtn, prevBtn, playBtn, nextBtn, repeatBtn),
      ),
    ),
    // Its own column, so Up from the progress bar reaches Song and Video.
    h('div', { class: 'np-side', dataset: { column: '1' } }, h('h2', { class: 'row-title' }, 'Up next'), h('div', { class: 'np-queue-wrap scroller' }, queue)),
  );

  let shownId = null;
  let shownLen = -1;
  function render(s) {
    const cur = s.current;
    if (!cur) return;
    if (cur.id !== shownId) {
      shownId = cur.id;
      clear(art);
      art.classList.toggle('wide', cur.type === 'video');
      if (cur.thumb) art.appendChild(artImg(cur.thumb, cur.type === 'video' ? 53 : 30));
      wash.set(cur.thumb);
      title.textContent = cur.title;
      artist.textContent = cur.artist || cur.subtitle || '';
      album.textContent = cur.album || '';
    }
    const d = s.duration || cur.duration || 0;
    played.style.width = d ? (s.time / d) * 100 + '%' : '0';
    timeNow.textContent = fmtDuration(s.time);
    timeEnd.textContent = d ? fmtDuration(d) : '';
    setIcon(playBtn.__icon, s.playing ? 'pause' : 'play');
    playBtn.lastChild.textContent = s.playing ? 'Pause' : s.loading ? 'Loading' : 'Play';
    playBtn.classList.toggle('loading', s.loading);
    shuffleBtn.classList.toggle('on', s.shuffle);
    repeatBtn.classList.toggle('on', s.repeat !== 'off');
    setIcon(repeatBtn.__icon, s.repeat === 'one' ? 'repeatOne' : 'repeat');
    // The queue is rebuilt only when it changes, so focus inside it survives.
    if (s.queue.length !== shownLen || queue.__index !== s.index) {
      const keep = queue.contains(currentFocus());
      shownLen = s.queue.length;
      queue.__index = s.index;
      clear(queue);
      s.queue.forEach((it, i) => {
        if (i < s.index) return;
        const row = h(
          'div',
          { class: 'trackrow focusable' + (i === s.index ? ' now' : ''), onActivate: () => jumpTo(i) },
          it.thumb ? artImg(it.thumb, 4.5, 'track-art') : h('span', { class: 'track-art' }),
          h('span', { class: 'track-text' }, h('span', { class: 'track-title' }, it.title), h('span', { class: 'track-sub' }, it.artist || it.subtitle || '')),
          h('span', { class: 'track-time' }, it.duration ? fmtDuration(it.duration) : ''),
        );
        queue.appendChild(row);
      });
      if (keep) focus(queue.firstChild || playBtn);
    }
  }

  const layer = {
    el,
    onBack: () => {
      close();
      return true;
    },
    onKey: (k) => {
      const s = musicState();
      if (k === 'play' || k === 'pause' || k === 'playpause') return toggleMusic(), true;
      if (k === 'ff') return seekMusic(s.time + 15), true;
      if (k === 'rw') return seekMusic(s.time - 15), true;
      if (k === 'pagedown') return next(), true;
      if (k === 'pageup') return prev(), true;
      if (currentFocus() === bar && (k === 'left' || k === 'right')) {
        seekMusic(s.time + (k === 'left' ? -10 : 10));
        return true;
      }
      return false;
    },
  };
  document.body.appendChild(el);
  pushLayer(layer);
  const unsubscribe = onMusic(render);
  focus(playBtn);
  open = { close };

  function close() {
    unsubscribe();
    popLayer(layer);
    el.remove();
    open = null;
  }
}
