import Hls from 'hls.js';
import { api } from './api.js';
import { reportCast } from './cast.js';
import { pauseMusic } from './music.js';
import { h, clear, icon, setIcon } from './dom.js';
import { currentFocus, focus, onFocusChange, popLayer, pushLayer, topLayer } from './nav.js';
import { SB_CATEGORIES, getSettings, historyEntry, isSubscribed, recordProgress, toggleSub } from './state.js';
import { artImg, videoArt } from './art.js';
import { BEST_PROFILE, FALLBACK, PROFILE_NAMES, PROFILE_RANK, adWait, adWaitNote, canPlay, profileOf } from './media.js';
import { card, openMenu, spinner, toast } from './ui.js';
import { DashEngine } from './dash.js';
import { fmtAge, fmtDuration, fmtViews } from './util.js';

const SB_LABELS = {};
SB_CATEGORIES.forEach(([key, label]) => (SB_LABELS[key] = label));
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

// The TV always starts at the best quality, whatever the phone and desktop app
// is set to; 8K is left to screens that can show it.
const MAX_HEIGHT = screen.width * (window.devicePixelRatio || 1) >= 7680 ? 0 : 2160;

let hooks = { openChannel: null };
let active = null;

export function setPlayerHooks(h) {
  hooks = h;
}

export function activePlayer() {
  return active;
}

export { support } from './media.js';

export function play(queue, index, opts) {
  pauseMusic();
  if (active) active.close();
  active = new Player(queue, index, opts || {});
}

class Player {
  constructor(queue, index, opts) {
    this.queue = queue.slice();
    this.index = index;
    this.opts = opts;
    this.hls = null;
    this.info = null;
    this.segments = [];
    this.sbEnabled = true;
    this.osdVisible = false;
    this.pendingSeek = null;
    this.seekPresses = 0;
    this.lastSeekKey = 0;
    this.loadToken = 0;
    this.build();
    pushLayer(this.layer);
    this.unlisten = onFocusChange((el) => {
      this.el.classList.toggle('osd-expanded', !!el.closest('.queue-row'));
    });
    this.ticker = setInterval(() => this.tick(), 250);
    this.onSubs = () => this.syncSubscribe();
    window.addEventListener('ct:subs', this.onSubs);
    this.saver = setInterval(() => this.saveProgress(false), 10000);
    this.reporter = setInterval(() => this.report(), 5000);
    this.load(this.queue[this.index], opts.start);
  }

  // --- DOM -------------------------------------------------------------------------

  build() {
    const v = (this.video = h('video', { class: 'player-video', playsinline: true }));
    v.addEventListener('playing', () => {
      this.setBusy(false);
      this.syncPlayIcon();
      this.lastGood = this.codec;
      if (!this.recorded) {
        this.recorded = true;
        this.saveProgress(true);
      }
      this.armHide();
    });
    v.addEventListener('pause', () => {
      this.syncPlayIcon();
      this.saveProgress(true);
      this.showOsd();
    });
    v.addEventListener('waiting', () => {
      this.setBusy(true);
      this.report();
      this.onStall();
    });
    v.addEventListener('canplay', () => this.setBusy(false));
    v.addEventListener('timeupdate', () => this.renderBar());
    ['playing', 'pause', 'seeked', 'ended', 'volumechange'].forEach((e) => v.addEventListener(e, () => this.report()));
    v.addEventListener('progress', () => this.renderBar());
    v.addEventListener('ended', () => this.onEnded());
    v.addEventListener('click', () => {
      this.togglePlay();
      this.showOsd();
    });

    this.titleEl = h('div', { class: 'osd-title' });
    this.subEl = h('div', { class: 'osd-sub' });
    this.timeEl = h('div', { class: 'osd-time' });
    this.chapterEl = h('div', { class: 'osd-chapter' });
    this.qualityEl = h('div', { class: 'osd-badges' });

    this.buffered = h('div', { class: 'sb-buffered' });
    this.played = h('div', { class: 'sb-played' });
    this.marks = h('div', { class: 'sb-marks' });
    this.ticks = h('div', { class: 'sb-ticks' });
    this.knob = h('div', { class: 'sb-knob' });
    this.previewThumb = h('div', { class: 'sb-thumb' });
    this.previewTime = h('div', { class: 'sb-time' });
    this.previewChapter = h('div', { class: 'sb-chapter' });
    this.preview = h('div', { class: 'sb-preview' }, this.previewThumb, this.previewTime, this.previewChapter);
    this.seekbar = h(
      'div',
      {
        class: 'seekbar focusable',
        // OK jumps to the scrubbed position at once; otherwise it toggles play.
        onActivate: () => (this.pendingSeek != null ? this.commitSeek() : this.togglePlay()),
      },
      h('div', { class: 'sb-track' }, this.buffered, this.marks, this.played, this.ticks),
      this.knob,
      this.preview,
    );
    this.seekbar.addEventListener('click', (e) => {
      const r = this.seekbar.getBoundingClientRect();
      this.seekTo(((e.clientX - r.left) / r.width) * this.duration());
    });

    this.playIcon = icon('pause');
    const btn = (iconEl, label, fn, cls) => {
      const labelEl = h('span', { class: 'pbtn-label' }, label);
      const el = h('div', { class: 'pbtn focusable' + (cls ? ' ' + cls : ''), onActivate: fn }, iconEl, labelEl);
      el.__label = labelEl;
      return el;
    };
    this.playBtn = btn(this.playIcon, 'Play', () => this.togglePlay());
    this.nextBtn = btn(icon('next'), 'Next', () => this.playNext());
    this.qualityBtn = btn(icon('tune'), 'Auto', () => this.qualityMenu());
    this.audioBtn = btn(icon('audio'), 'Audio', () => this.audioMenu());
    this.speedBtn = btn(icon('speed'), '1x', () => this.speedMenu());
    this.ccBtn = btn(icon('cc'), 'Off', () => this.captionMenu());
    this.sbBtn = btn(icon('shield'), 'Skip on', () => this.toggleSb());
    // Opened from Now Playing, the player can hand the song back to it.
    this.songBtn = this.opts.onSong ? btn(icon('music'), 'Song', () => this.toSong()) : null;
    this.channelBtn = btn(icon('person'), 'Channel', () => this.openChannel());
    this.subBtn = btn(icon('plus'), 'Subscribe', () => this.toggleSubscribe());

    this.queueTrack = h('div', { class: 'track' });
    this.queueRow = h(
      'div',
      { class: 'queue-row row', dataset: { group: 'queue' } },
      h('div', { class: 'row-title' }, 'Up next'),
      h('div', { class: 'row-viewport' }, this.queueTrack),
    );

    this.osd = h(
      'div',
      { class: 'osd' },
      h('div', { class: 'osd-top' }, this.titleEl, this.subEl),
      h(
        'div',
        { class: 'osd-bottom' },
        h('div', { class: 'osd-line' }, this.chapterEl, this.qualityEl, this.timeEl),
        this.seekbar,
        h(
          'div',
          { class: 'osd-buttons', dataset: { group: 'buttons' } },
          this.playBtn,
          this.nextBtn,
          this.songBtn,
          h('div', { class: 'pbtn-gap' }),
          this.qualityBtn,
          this.audioBtn,
          this.speedBtn,
          this.ccBtn,
          this.sbBtn,
          h('div', { class: 'pbtn-gap' }),
          this.channelBtn,
          this.subBtn,
        ),
        this.queueRow,
      ),
    );

    this.busy = h('div', { class: 'player-busy' }, spinner());
    this.pausedBadge = h('div', { class: 'paused-badge' }, icon('pause'));
    this.errorEl = h('div', { class: 'player-error hidden' });
    this.upNext = h('div', { class: 'upnext hidden' });

    this.el = h('div', { class: 'player' }, v, this.busy, this.pausedBadge, this.errorEl, this.osd, this.upNext);
    document.body.appendChild(this.el);
    this.layer = { el: this.el, onKey: (k) => this.onKey(k), onBack: () => this.onBack() };
  }

  // --- Loading ---------------------------------------------------------------------

  async load(item, start) {
    const token = ++this.loadToken;
    this.detach();
    this.item = item;
    this.info = null;
    this.segments = [];
    this.recorded = false;
    this.refreshed = false;
    this.recovered = false;
    this.lastSaved = 0;
    this.cancelUpNext();
    this.errorEl.classList.add('hidden');
    this.titleEl.textContent = item.title || '';
    this.subEl.textContent = item.channel || '';
    clear(this.marks);
    clear(this.ticks);
    this.renderQueue();
    this.setBusy(true);
    this.showOsd(this.seekbar);

    let info;
    try {
      info = await api.video(item.id);
    } catch (e) {
      if (token === this.loadToken) this.fail(e.message);
      return;
    }
    if (token !== this.loadToken) return;
    this.info = info;
    if (adWait(info) > 2) toast(adWaitNote(info));
    this.item = Object.assign({}, item, {
      title: info.title,
      channel: info.channel,
      channelId: info.channelId,
      duration: info.duration,
      live: info.live,
    });
    this.titleEl.textContent = info.title;
    this.subEl.textContent = [info.channel, fmtViews(info.views), fmtAge(info.published)].filter(Boolean).join(' • ');
    this.renderChapters();
    this.syncSubscribe();
    this.el.classList.toggle('is-live', !!info.live);

    api
      .sponsor(item.id)
      .then((segs) => {
        if (token === this.loadToken) this.setSegments(segs);
      })
      .catch(() => {});

    if (start == null && !info.live && info.position > 15 && (!info.duration || info.position < info.duration - 20)) {
      start = info.position;
      toast('Resumed at ' + fmtDuration(start));
    }
    this.attach(start || 0);
  }

  // attach starts the stream; profile and height pick a quality chosen in the
  // menu from another codec family.
  attach(start, profile, height, fps) {
    const s = getSettings();
    const info = this.info;
    const v = this.video;
    v.playbackRate = s.speed || 1;
    this.speedBtn.__label.textContent = v.playbackRate + 'x';
    this.codec = profile || BEST_PROFILE;
    this.wantLevel = height ? { height, fps } : null;
    this.muxed = null;
    // A video played the TV way comes as DASH; the rest as HLS.
    const Engine = info.dash ? DashEngine : Hls;
    const url = info.dash
      ? '/api/dash/' + info.id + '/manifest.mpd?codec=' + this.codec + '&max=' + MAX_HEIGHT
      : '/api/hls/' + info.id + '/master.m3u8?codec=' + this.codec + '&max=' + MAX_HEIGHT + '&audio=' + encodeURIComponent(this.audioPref());

    if ((info.dash || info.hls) && Engine.isSupported()) {
      const hls = (this.hls = new Engine({
        startPosition: start > 0 ? start : -1,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        backBufferLength: 20,
        abrEwmaDefaultEstimate: 8000000,
        capLevelToPlayerSize: false,
        enableWorker: true,
      }));
      hls.on(Hls.Events.ERROR, (_, d) => this.onHlsError(d));
      hls.on(Hls.Events.LEVEL_SWITCHED, (_, d) => {
        const l = hls.levels[d.level];
        this.log('switched', l && l.height, 'auto=' + hls.autoLevelEnabled);
        this.syncQuality();
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => this.applyAudioPreference());
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => this.syncAudio());
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        this.reports = 0;
        // The server answers with the best format the video has, not always the one asked for.
        this.codec = profileOf(hls.levels.length && hls.levels[0].videoCodec) || this.codec;
        this.log('levels', hls.levels.map((l) => l.height + ':' + l.codecSet).join(' '), 'codec=' + this.codec, navigator.userAgent);
        if (this.wantLevel) {
          const i = this.levelIndex(this.wantLevel.height, this.wantLevel.fps);
          if (i >= 0) hls.currentLevel = i;
        } else {
          // The top level of the chosen format, held rather
          // than left to the bandwidth estimate.
          const i = this.bestLevel();
          if (i >= 0) hls.currentLevel = i;
        }
        this.tryPlay();
        if (!info.dash) this.loadLanguages();
      });
      hls.loadSource(url);
      hls.attachMedia(v);
    } else if (info.hls && v.canPlayType('application/vnd.apple.mpegurl')) {
      this.nativeSource('/api/hls/' + info.id + '/master.m3u8?codec=avc&max=' + MAX_HEIGHT + '&audio=' + encodeURIComponent(this.audioPref()), start);
    } else if (info.progressive) {
      this.nativeSource('/api/stream/' + info.id, start);
    } else {
      this.fail('This TV cannot play the stream');
      return;
    }
    this.applyCaptionPreference();
    this.syncQuality();
    this.syncAudio();
  }

  nativeSource(src, start) {
    const v = this.video;
    v.src = src;
    if (start > 0) v.addEventListener('loadedmetadata', () => (v.currentTime = start), { once: true });
    this.tryPlay();
  }

  detach() {
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    const v = this.video;
    Array.prototype.slice.call(v.querySelectorAll('track')).forEach((t) => t.remove());
    v.removeAttribute('src');
    try {
      v.load();
    } catch (e) {
      // Nothing to unload.
    }
  }

  tryPlay() {
    const p = this.video.play();
    if (p && p.catch) {
      p.catch(() => {
        this.setBusy(false);
        this.syncPlayIcon();
        this.showOsd(this.playBtn);
      });
    }
  }

  // log sends what the TV's player did to the server log, a few lines per
  // video, since the TV browser's console cannot be reached.
  log(...parts) {
    this.reports = (this.reports || 0) + 1;
    if (this.reports > 20) return;
    fetch('/api/log', { method: 'POST', body: [this.info && this.info.id].concat(parts).join(' | ') }).catch(() => {});
  }

  onHlsError(d) {
    const level = this.hls && this.hls.levels[d.level != null ? d.level : this.hls.loadLevel];
    this.log(d.fatal ? 'FATAL' : 'error', d.type, d.details, d.error && d.error.message, level && level.height + ' ' + level.codecSet, 'auto=' + (this.hls && this.hls.autoLevelEnabled));
    if (!d.fatal) return;
    if (d.type === Hls.ErrorTypes.NETWORK_ERROR) {
      // Stream URLs expire after a few hours; fetch fresh ones once.
      if (!this.refreshed) {
        this.refreshed = true;
        this.reloadFresh();
      } else {
        this.fail('Network error while loading the video');
      }
    } else if (this.lastGood ? this.codec !== this.lastGood : FALLBACK[this.codec]) {
      // A format this TV cannot decode: back to the last one that played, or
      // down to the next format.
      const to = this.lastGood || FALLBACK[this.codec];
      toast('This TV cannot play ' + PROFILE_NAMES[this.codec] + '; trying ' + PROFILE_NAMES[to]);
      const t = this.video.currentTime;
      this.detach();
      this.attach(t, to);
    } else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !this.recovered) {
      this.recovered = true;
      this.hls.recoverMediaError();
    } else if (this.info && this.info.progressive) {
      toast('Falling back to basic quality');
      const t = this.video.currentTime;
      this.detach();
      this.nativeSource('/api/stream/' + this.info.id, t);
    } else {
      this.fail('This TV cannot decode the stream');
    }
  }

  async reloadFresh() {
    const t = this.video.currentTime;
    const token = this.loadToken;
    try {
      const info = await api.video(this.info.id, true);
      if (token !== this.loadToken) return;
      this.info = info;
      this.detach();
      this.attach(t);
    } catch (e) {
      this.fail(e.message);
    }
  }

  fail(message) {
    this.setBusy(false);
    clear(this.errorEl);
    this.errorEl.appendChild(h('div', null, message));
    this.errorEl.classList.remove('hidden');
    this.showOsd(this.queue.length > this.index + 1 ? this.nextBtn : this.channelBtn);
  }

  // --- State -----------------------------------------------------------------------

  duration() {
    const d = this.video.duration;
    if (isFinite(d) && d > 0) return d;
    return (this.info && this.info.duration) || 0;
  }

  setBusy(on) {
    this.busy.classList.toggle('hidden', !on);
  }

  syncPlayIcon() {
    const paused = this.video.paused;
    setIcon(this.playIcon, paused ? 'play' : 'pause');
    this.playBtn.__label.textContent = paused ? 'Play' : 'Pause';
    this.el.classList.toggle('is-paused', paused);
  }

  togglePlay() {
    if (this.video.paused) this.tryPlay();
    else this.video.pause();
  }

  tick() {
    if (!this.sbEnabled || this.pendingSeek != null || this.video.paused) return;
    const t = this.video.currentTime;
    for (const s of this.segments) {
      if (s.mode === 'skip' && s.action === 'skip' && !s.done && t >= s.start && t < s.end - 0.5) {
        s.done = true;
        this.video.currentTime = Math.min(s.end, this.duration() - 0.1);
        toast('Skipped: ' + (SB_LABELS[s.category] || s.category));
        break;
      }
    }
  }

  saveProgress(force) {
    if (!this.info || this.info.live) return;
    const pos = this.video.currentTime || 0;
    if (!force && Math.abs(pos - this.lastSaved) < 5) return;
    if (pos < 1 && !force) return;
    this.lastSaved = pos;
    const it = this.item;
    recordProgress({
      id: it.id,
      title: it.title,
      channel: it.channel,
      channelId: it.channelId,
      duration: it.duration || this.duration(),
      position: pos,
    });
    // Signed in, the server also adds it to the YouTube account's history.
    api.watch({ id: it.id, position: pos, duration: it.duration || this.duration() }).catch(() => {});
  }

  // A linked phone mirrors this: its seek bar, play button and volume.
  report() {
    if (!this.item) return;
    const v = this.video;
    const state = v.ended ? 0 : v.paused ? 2 : v.readyState < 3 ? 3 : 1;
    reportCast({
      videoId: this.item.id,
      currentTime: v.currentTime || 0,
      duration: this.duration(),
      state,
      volume: Math.round(v.volume * 100),
      muted: v.muted,
    });
  }

  remoteSeek(t) {
    this.seekTo(t);
    this.showOsd(this.seekbar);
  }

  // --- Seeking ---------------------------------------------------------------------

  seekBy(dir) {
    if (this.info && this.info.live) return;
    const now = Date.now();
    this.seekPresses = now - this.lastSeekKey < 1200 ? this.seekPresses + 1 : 0;
    this.lastSeekKey = now;
    const step = this.seekPresses < 4 ? 10 : this.seekPresses < 12 ? 30 : 60;
    const base = this.pendingSeek != null ? this.pendingSeek : this.video.currentTime;
    this.pendingSeek = Math.max(0, Math.min(base + dir * step, Math.max(0, this.duration() - 1)));
    this.renderBar();
    clearTimeout(this.seekTimer);
    this.seekTimer = setTimeout(() => this.commitSeek(), 1100);
  }

  commitSeek() {
    clearTimeout(this.seekTimer);
    const t = this.pendingSeek;
    this.pendingSeek = null;
    if (t != null) this.seekTo(t);
  }

  seekTo(t) {
    // Segments ahead of the new position are skipped again; one being
    // rewatched on purpose is left alone.
    this.segments.forEach((s) => {
      if (s.start >= t - 0.5) s.done = false;
    });
    this.video.currentTime = t;
    this.renderBar();
    this.armHide();
  }

  // --- Rendering -------------------------------------------------------------------

  renderBar() {
    const d = this.duration();
    const v = this.video;
    const t = this.pendingSeek != null ? this.pendingSeek : v.currentTime;
    if (this.info && this.info.live) {
      this.timeEl.textContent = 'LIVE';
      this.played.style.width = '100%';
      return;
    }
    const pct = d ? Math.min(100, (t / d) * 100) : 0;
    this.played.style.width = (d ? (v.currentTime / d) * 100 : 0) + '%';
    this.knob.style.left = pct + '%';
    this.el.classList.toggle('seeking', this.pendingSeek != null);
    if (this.pendingSeek != null) this.renderPreview(t, pct);
    if (v.buffered.length && d) {
      let end = 0;
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= v.currentTime + 1) end = Math.max(end, v.buffered.end(i));
      }
      this.buffered.style.width = (end / d) * 100 + '%';
    }
    this.timeEl.textContent = fmtDuration(t) + ' / ' + fmtDuration(d);
    const ch = this.info && this.info.chapters.filter((c) => t >= c.start && t < c.end)[0];
    this.chapterEl.textContent = ch ? ch.title : '';
  }

  // renderPreview shows the storyboard frame, time and chapter for a scrub
  // position, kept inside the bar at either end.
  renderPreview(t, pct) {
    const sb = this.info && this.info.storyboard;
    const box = this.previewThumb;
    if (sb && sb.sheets.length) {
      const per = sb.rows * sb.cols;
      let i = Math.floor(t / sb.interval);
      const sheet = Math.min(Math.floor(i / per), sb.sheets.length - 1);
      // The last sheet holds only the frames that remain, in fewer rows.
      const total = Math.ceil(this.duration() / sb.interval) || per * sb.sheets.length;
      const frames = Math.max(1, Math.min(per, total - sheet * per));
      const rows = Math.ceil(frames / sb.cols);
      i = Math.max(0, Math.min(i - sheet * per, frames - 1));
      const w = box.clientWidth || 320;
      const hgt = (w * sb.height) / sb.width;
      box.style.display = '';
      box.style.height = hgt + 'px';
      box.style.backgroundImage = 'url("' + sb.sheets[sheet] + '")';
      box.style.backgroundSize = sb.cols * w + 'px ' + rows * hgt + 'px';
      box.style.backgroundPosition = -(i % sb.cols) * w + 'px ' + -Math.floor(i / sb.cols) * hgt + 'px';
      if (sb.sheets[sheet + 1]) new Image().src = sb.sheets[sheet + 1];
    } else {
      box.style.display = 'none';
    }
    this.previewTime.textContent = fmtDuration(t);
    const ch = this.info && this.info.chapters.filter((c) => t >= c.start && t < c.end)[0];
    this.previewChapter.textContent = ch ? ch.title : '';
    const bar = this.seekbar.clientWidth || 1;
    const half = ((this.preview.offsetWidth || 0) / 2 / bar) * 100;
    this.preview.style.left = Math.max(half, Math.min(100 - half, pct)) + '%';
  }

  renderChapters() {
    clear(this.ticks);
    const d = this.info.duration;
    if (!d) return;
    this.info.chapters.forEach((c) => {
      if (c.start > 0) this.ticks.appendChild(h('div', { class: 'sb-tick', style: { left: (c.start / d) * 100 + '%' } }));
    });
  }

  setSegments(segs) {
    const prefs = getSettings().sb;
    this.segments = segs
      .map((s) => Object.assign({}, s, { mode: prefs[s.category] || 'off', done: false }))
      .filter((s) => s.mode !== 'off');
    clear(this.marks);
    const d = this.info.duration || this.duration();
    if (!d) return;
    this.segments.forEach((s) => {
      const width = Math.max(0.4, ((s.end - s.start) / d) * 100);
      this.marks.appendChild(
        h('div', { class: 'sb-mark cat-' + s.category, style: { left: (s.start / d) * 100 + '%', width: width + '%' } }),
      );
    });
    const skips = this.segments.filter((s) => s.mode === 'skip').length;
    this.sbBtn.__label.textContent = this.sbEnabled ? (skips ? 'Skip ' + skips : 'Skip on') : 'Skip off';
  }

  renderQueue() {
    clear(this.queueTrack);
    this.queueTrack.style.transform = '';
    this.queue.forEach((item, i) => {
      const c = card(item, { onActivate: () => this.jump(i) });
      if (i === this.index) c.classList.add('now-playing');
      this.queueTrack.appendChild(c);
    });
    this.queueRow.classList.toggle('hidden', this.queue.length < 2);
    this.el.classList.toggle('has-queue', this.queue.length > 1);
    this.nextBtn.classList.toggle('disabled', this.index >= this.queue.length - 1);
  }

  syncSubscribe() {
    const on = this.info && isSubscribed(this.info.channelId);
    setIcon(this.subBtn.firstChild, on ? 'check' : 'plus');
    this.subBtn.__label.textContent = on ? 'Subscribed' : 'Subscribe';
  }

  syncQuality() {
    const badges = [];
    if (this.hls && this.hls.levels && this.hls.currentLevel >= 0) {
      const l = this.hls.levels[this.hls.currentLevel];
      if (l) {
        badges.push(levelLabel(l));
        if (l.videoRange === 'PQ' || l.videoRange === 'HLG') badges.push('HDR');
      }
      this.qualityBtn.__label.textContent = this.hls.autoLevelEnabled ? 'Auto' : levelLabel(l);
    } else if (this.info && !this.hls) {
      this.qualityBtn.__label.textContent = this.info.hls ? 'Auto' : '360p';
    }
    clear(this.qualityEl);
    badges.forEach((b) => this.qualityEl.appendChild(h('span', { class: 'qbadge' }, b)));
  }

  audioPref() {
    return this.audioOverride != null ? this.audioOverride : getSettings().audioLang || '';
  }

  // loadLanguages finds the languages of a manifest that bakes the audio into
  // each quality, where hls.js sees no audio tracks to switch between.
  loadLanguages() {
    const id = this.info.id;
    api
      .languages(id, this.audioPref())
      .then((r) => {
        if (!this.info || this.info.id !== id) return;
        this.muxed = r.languages.length > 1 ? r : null;
        this.syncAudio();
      })
      .catch(() => {});
  }

  syncAudio() {
    const tracks = (this.hls && this.hls.audioTracks) || [];
    if (tracks.length < 2 && this.muxed) {
      const cur = this.muxed.languages.filter((l) => l.lang === this.muxed.selected)[0];
      this.audioBtn.classList.remove('hidden');
      this.audioBtn.__label.textContent = cur ? cur.name : 'Audio';
      return;
    }
    this.audioBtn.classList.toggle('hidden', tracks.length < 2);
    const t = tracks[this.hls ? this.hls.audioTrack : -1];
    this.audioBtn.__label.textContent = t ? shortAudio(t) : 'Audio';
  }

  applyAudioPreference() {
    const tracks = (this.hls && this.hls.audioTracks) || [];
    const pref = this.audioOverride != null ? this.audioOverride : getSettings().audioLang;
    let idx = -1;
    if (pref) idx = indexWhere(tracks, (t) => t.lang === pref || (t.lang || '').indexOf(pref + '-') === 0);
    if (idx < 0) idx = indexWhere(tracks, (t) => t.default);
    if (idx < 0) idx = indexWhere(tracks, (t) => /original/i.test(t.name || ''));
    if (idx >= 0 && idx !== this.hls.audioTrack) this.hls.audioTrack = idx;
    this.syncAudio();
  }

  // --- OSD -------------------------------------------------------------------------

  showOsd(focusEl) {
    this.osdVisible = true;
    this.el.classList.add('osd-visible');
    if (focusEl) focus(focusEl);
    else if (!this.el.contains(currentFocus())) focus(this.seekbar);
    this.armHide();
  }

  hideOsd() {
    this.osdVisible = false;
    this.el.classList.remove('osd-visible', 'osd-expanded');
    focus(this.seekbar, { noScroll: true });
  }

  armHide() {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      if (!this.video.paused && this.pendingSeek == null && topLayer() === this.layer && !this.upNextActive) this.hideOsd();
    }, 5000);
  }

  onKey(k) {
    if (k === 'play') return this.tryPlay(), true;
    if (k === 'pause') return this.video.pause(), true;
    if (k === 'playpause') return this.togglePlay(), this.showOsd(), true;
    if (k === 'stop') return this.close(), true;
    if (k === 'ff' || k === 'rw') return this.showOsd(this.seekbar), this.seekBy(k === 'ff' ? 1 : -1), true;
    if (k === 'pagedown') return this.playNext(), true;
    if (this.upNextActive) return false;

    if (!this.osdVisible) {
      if (k === 'left' || k === 'right') {
        this.showOsd(this.seekbar);
        this.seekBy(k === 'left' ? -1 : 1);
      } else if (k === 'enter') {
        this.togglePlay();
        this.showOsd(this.seekbar);
      } else {
        // Up or Down brings up the controls on the progress bar, ready to scrub.
        this.showOsd(this.seekbar);
      }
      return true;
    }
    this.armHide();
    if (currentFocus() === this.seekbar) {
      if (k === 'left' || k === 'right') {
        this.seekBy(k === 'left' ? -1 : 1);
        return true;
      }
      if (k === 'up') {
        this.hideOsd();
        return true;
      }
    }
    return false;
  }

  onBack() {
    if (this.upNextActive) {
      this.cancelUpNext();
      this.showOsd(this.playBtn);
      return true;
    }
    if (this.osdVisible && currentFocus() !== this.seekbar) {
      this.el.classList.remove('osd-expanded');
      focus(this.seekbar);
      this.armHide();
      return true;
    }
    if (this.osdVisible && !this.video.paused) {
      this.hideOsd();
      return true;
    }
    this.close();
    return true;
  }

  // --- Menus -----------------------------------------------------------------------

  bestLevel() {
    const levels = (this.hls && this.hls.levels) || [];
    let best = -1;
    levels.forEach((l, i) => {
      const b = levels[best];
      if (!b || l.height > b.height || (l.height === b.height && (l.frameRate || 0) > (b.frameRate || 0)) ||
        (l.height === b.height && (l.frameRate || 0) === (b.frameRate || 0) && l.bitrate > b.bitrate)) best = i;
    });
    return best;
  }

  // onStall steps a held quality down one level when the TV keeps running out
  // of buffer, instead of stuttering at a level it cannot sustain.
  onStall() {
    const v = this.video;
    if (!this.hls || this.hls.autoLevelEnabled || v.seeking || this.pendingSeek != null || v.currentTime < 2) return;
    const now = Date.now();
    this.stalls = (this.stalls || []).filter((t) => now - t < 20000);
    this.stalls.push(now);
    if (this.stalls.length < 3) return;
    this.stalls = [];
    const levels = this.hls.levels;
    const cur = levels[this.hls.currentLevel];
    if (!cur) return;
    let lower = -1;
    levels.forEach((l, i) => {
      if (l.height < cur.height && (lower < 0 || l.height > levels[lower].height || (l.height === levels[lower].height && l.bitrate > levels[lower].bitrate))) lower = i;
    });
    if (lower < 0) return;
    this.hls.currentLevel = lower;
    toast('Lowered to ' + levelLabel(levels[lower]) + ' to stop buffering');
    this.syncQuality();
  }

  levelIndex(height, fps) {
    const levels = (this.hls && this.hls.levels) || [];
    let best = -1;
    levels.forEach((l, i) => {
      if (l.height !== height) return;
      const lf = l.frameRate || 0;
      if (best < 0 || Math.abs(lf - fps) < Math.abs((levels[best].frameRate || 0) - fps)) best = i;
    });
    return best;
  }

  // switchQuality plays a quality from the full list, reloading the stream
  // when it belongs to another codec family.
  switchQuality(profile, height, fps) {
    if (profile === this.codec) {
      const i = this.levelIndex(height, fps);
      if (i >= 0) this.hls.currentLevel = i;
      this.syncQuality();
      return;
    }
    const t = this.video.currentTime;
    this.detach();
    this.setBusy(true);
    this.attach(t, profile, height, fps);
  }

  async qualityMenu() {
    if (!this.hls || !this.hls.levels.length) {
      toast('Quality is fixed for this stream');
      return;
    }
    return this.allQualitiesMenu();
  }

  async allQualitiesMenu() {
    const id = this.info.id;
    if (!this.variants || this.variantsFor !== id) {
      this.variants = await api.variants(id).catch(() => []);
      this.variantsFor = id;
    }
    const cur = !this.hls.autoLevelEnabled && this.hls.levels[this.hls.currentLevel];
    const options = [{ label: 'Auto', value: 'auto', sub: PROFILE_NAMES[this.codec] + ', chosen by bandwidth' }];
    let current = 'auto';
    this.variants
      .slice()
      .sort((a, b) => b.height - a.height || PROFILE_RANK[b.profile] - PROFILE_RANK[a.profile] || b.fps - a.fps)
      .forEach((v) => {
        const value = v.profile + '|' + v.height + '|' + v.fps;
        const label = v.height + 'p' + (v.fps > 30 ? Math.round(v.fps) : '') + (v.profile === 'hdr' ? ' HDR' : '');
        const reported = { hdr: 'vp09.02.51.10.01.09.16.09.00', vp9: 'vp09.00.51.08', av1: 'av01.0.12M.10', avc: 'avc1.640033' }[v.profile];
        const sub = PROFILE_NAMES[v.profile] + ' • ' + (v.bandwidth / 1e6).toFixed(1) + ' Mbps' + (canPlay(reported) ? '' : ' • not reported by this TV');
        options.push({ label, value, sub });
        if (cur && v.profile === this.codec && cur.height === v.height && Math.abs((cur.frameRate || v.fps) - v.fps) < 1) current = value;
      });
    openMenu({
      title: 'Quality',
      subtitle: 'Every quality YouTube has for this video. Playing: ' + PROFILE_NAMES[this.codec],
      options,
      current,
      onSelect: (value) => {
        if (value === 'auto') {
          this.hls.currentLevel = -1;
          this.syncQuality();
          return;
        }
        const [profile, height, fps] = value.split('|');
        this.switchQuality(profile, parseInt(height, 10), parseFloat(fps));
      },
    });
  }

  audioMenu() {
    const tracks = (this.hls && this.hls.audioTracks) || [];
    if (tracks.length < 2 && this.muxed) return this.muxedAudioMenu();
    openMenu({
      title: 'Audio track',
      options: tracks
        .map((t, i) => ({ label: t.name || t.lang || 'Track ' + (i + 1), value: i, sub: t.lang }))
        .sort((a, b) => /original/i.test(b.label) - /original/i.test(a.label)),
      current: this.hls ? this.hls.audioTrack : -1,
      onSelect: (i) => {
        this.audioOverride = tracks[i].default || /original/i.test(tracks[i].name || '') ? '' : tracks[i].lang;
        this.hls.audioTrack = i;
      },
    });
  }

  // muxedAudioMenu switches language by reloading the stream in it, at the
  // same position and quality.
  muxedAudioMenu() {
    const langs = this.muxed.languages;
    openMenu({
      title: 'Audio track',
      options: langs.map((l) => ({ label: l.name, value: l.lang, sub: l.original ? 'Original' : l.dubbed ? 'Auto-dubbed' : l.lang })),
      current: this.muxed.selected,
      onSelect: (lang) => {
        if (lang === this.muxed.selected) return;
        const l = langs.filter((x) => x.lang === lang)[0];
        this.audioOverride = l && l.original ? '' : lang;
        const cur = this.hls && !this.hls.autoLevelEnabled && this.hls.levels[this.hls.currentLevel];
        const t = this.video.currentTime;
        this.detach();
        this.setBusy(true);
        this.attach(t, this.codec, cur ? cur.height : 0, cur ? cur.frameRate || 0 : 0);
      },
    });
  }

  speedMenu() {
    openMenu({
      title: 'Playback speed',
      options: SPEEDS.map((s) => ({ label: s === 1 ? 'Normal' : s + 'x', value: s })),
      current: this.video.playbackRate,
      onSelect: (s) => {
        this.video.playbackRate = s;
        this.speedBtn.__label.textContent = s + 'x';
      },
    });
  }

  captionMenu() {
    const caps = (this.info && this.info.captions) || [];
    if (!caps.length) {
      toast('No captions for this video');
      return;
    }
    const options = [{ label: 'Off', value: -1 }].concat(caps.map((c, i) => ({ label: c.name, value: i })));
    openMenu({
      title: 'Captions',
      options,
      current: this.caption ? caps.indexOf(this.caption) : -1,
      onSelect: (i) => this.setCaption(i < 0 ? null : caps[i]),
    });
  }

  applyCaptionPreference() {
    const pref = getSettings().captions;
    const caps = this.info.captions || [];
    let pick = null;
    if (pref) {
      pick =
        caps.filter((c) => !c.auto && (c.lang === pref || c.lang.indexOf(pref + '-') === 0))[0] ||
        caps.filter((c) => c.auto && (c.lang === pref + '-orig' || c.lang === pref))[0] ||
        null;
    }
    this.setCaption(pick);
  }

  setCaption(c) {
    const v = this.video;
    Array.prototype.slice.call(v.querySelectorAll('track')).forEach((t) => t.remove());
    this.caption = c;
    this.ccBtn.__label.textContent = c ? c.lang.split('-')[0].toUpperCase() : 'Off';
    if (!c) return;
    const track = h('track', {
      kind: 'subtitles',
      src: '/api/captions/' + this.info.id + '?lang=' + encodeURIComponent(c.lang) + (c.auto ? '&auto=1' : ''),
      srclang: c.lang,
      label: c.name,
    });
    v.appendChild(track);
    track.track.mode = 'showing';
  }

  toggleSb() {
    this.sbEnabled = !this.sbEnabled;
    this.setSegments(this.segments.map((s) => ({ category: s.category, action: s.action, start: s.start, end: s.end })));
    toast(this.sbEnabled ? 'SponsorBlock skipping on' : 'SponsorBlock skipping off');
  }

  async toggleSubscribe() {
    if (!this.info || !this.info.channelId) return;
    try {
      const on = await toggleSub({ id: this.info.channelId, name: this.info.channel });
      toast(on ? 'Subscribed to ' + this.info.channel : 'Unsubscribed');
      this.syncSubscribe();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  toSong() {
    const item = this.item;
    const t = this.video.currentTime;
    this.close();
    this.opts.onSong(item, t);
  }

  openChannel() {
    const id = this.item && this.item.channelId;
    if (!id) return;
    this.close();
    if (hooks.openChannel) hooks.openChannel(id);
  }

  // --- Queue -----------------------------------------------------------------------

  jump(i) {
    this.saveProgress(true);
    this.index = i;
    // Songs start from the top rather than where they were left.
    this.load(this.queue[i], this.opts.onSong ? 0 : undefined);
  }

  async nextItem() {
    if (this.index < this.queue.length - 1) return this.queue[this.index + 1];
    if (!this.info || !this.info.channelId) return null;
    try {
      const res = await api.channel(this.info.channelId);
      const seen = {};
      this.queue.forEach((q) => (seen[q.id] = true));
      const next = res.items.filter((it) => {
        if (seen[it.id] || it.live) return false;
        const h0 = historyEntry(it.id);
        return !h0 || !h0.duration || h0.position < h0.duration * 0.9;
      })[0];
      if (next) {
        this.queue.push(next);
        this.renderQueue();
      }
      return next || null;
    } catch (e) {
      return null;
    }
  }

  async playNext() {
    const next = await this.nextItem();
    if (!next) {
      toast('Nothing more to play');
      return;
    }
    this.jump(this.index + 1);
  }

  async onEnded() {
    if (this.info && !this.info.live) {
      this.lastSaved = -1;
      this.saveProgress(true);
    }
    if (this.opts.onSong && this.index < this.queue.length - 1) return this.jump(this.index + 1);
    if (!getSettings().autoplay) {
      this.showOsd(this.playBtn);
      return;
    }
    const next = await this.nextItem();
    if (!next) {
      this.showOsd(this.channelBtn);
      return;
    }
    this.showUpNext(next);
  }

  showUpNext(next) {
    let left = 8;
    const count = h('span', null, String(left));
    const playNow = h('div', { class: 'btn focusable primary', onActivate: () => this.jump(this.index + 1) }, icon('play'), h('span', null, 'Play now'));
    const cancel = h('div', { class: 'btn focusable', onActivate: () => this.onBack() }, h('span', null, 'Cancel'));
    clear(this.upNext);
    this.upNext.appendChild(
      h(
        'div',
        { class: 'upnext-card' },
        artImg(videoArt(next.id), 20),
        h(
          'div',
          { class: 'upnext-info' },
          h('div', { class: 'upnext-label' }, 'Up next in ', count),
          h('div', { class: 'upnext-title' }, next.title),
          h('div', { class: 'upnext-sub' }, next.channel || ''),
          h('div', { class: 'upnext-buttons' }, playNow, cancel),
        ),
      ),
    );
    this.upNext.classList.remove('hidden');
    this.upNextActive = true;
    focus(playNow);
    this.upNextTimer = setInterval(() => {
      left--;
      count.textContent = String(left);
      if (left <= 0) this.jump(this.index + 1);
    }, 1000);
  }

  cancelUpNext() {
    clearInterval(this.upNextTimer);
    this.upNextActive = false;
    this.upNext.classList.add('hidden');
  }

  close() {
    this.saveProgress(true);
    this.loadToken++;
    clearInterval(this.ticker);
    clearInterval(this.saver);
    clearInterval(this.reporter);
    window.removeEventListener('ct:subs', this.onSubs);
    reportCast({ videoId: '', state: -1, volume: Math.round(this.video.volume * 100), muted: this.video.muted });
    clearTimeout(this.hideTimer);
    clearTimeout(this.seekTimer);
    this.cancelUpNext();
    this.unlisten();
    this.detach();
    popLayer(this.layer);
    this.el.remove();
    if (active === this) active = null;
  }
}

function levelLabel(l) {
  if (!l) return 'Auto';
  const fps = l.frameRate || (l.attrs && parseFloat(l.attrs['FRAME-RATE'])) || 0;
  return l.height + 'p' + (fps > 30 ? Math.round(fps) : '');
}

function shortAudio(t) {
  const name = (t.name || t.lang || 'Audio').split(' - ')[0];
  return name.length > 12 ? (t.lang || name).toUpperCase() : name;
}

function indexWhere(list, fn) {
  for (let i = 0; i < list.length; i++) if (fn(list[i])) return i;
  return -1;
}
