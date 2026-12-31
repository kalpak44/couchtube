import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../../../web/src/api.js';
import { BEST_PROFILE, FALLBACK, PROFILE_NAMES, PROFILE_RANK, adWait, adWaitNote, keepsStalling, levelBelow, profileOf, topLevel } from '../../../web/src/media.js';
import { videoArt } from '../../../web/src/art.js';
import { pauseMusic, resumeSong } from '../../../web/src/music.js';
import { DashEngine } from '../../../web/src/dash.js';
import { SB_CATEGORIES, getSettings, isSubscribed, recordProgress, toggleSub } from '../../../web/src/state.js';
import { fmtAge, fmtCount, fmtDuration, fmtViews } from '../../../web/src/util.js';
import { MIcon } from './music.jsx';
import { Icon, VideoCard } from '../components.jsx';
import { navigate, queueFor, setQueue, swap, toast } from '../lib.js';

const SB_LABELS = {};
SB_CATEGORIES.forEach(([k, l]) => (SB_LABELS[k] = l));
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

// A phone holds the best quality its own screen can show, since more would only
// cost data and battery; computers may be on a larger display, so get it all.
function screenCap() {
  if (!window.matchMedia || !window.matchMedia('(pointer: coarse)').matches) return 0;
  const px = Math.min(screen.width, screen.height) * (window.devicePixelRatio || 1);
  return [1080, 1440, 2160].find((h) => h >= px) || 0;
}

function levelLabel(height, fps, profile) {
  return height + 'p' + (fps > 30 ? Math.round(fps) : '') + (profile === 'hdr' ? ' HDR' : '');
}

// Session owns one video's stream: hls.js, the format, SponsorBlock skips and
// progress reports. The page renders from its fields after each change().
class Session {
  constructor(video, id, change) {
    this.video = video;
    this.id = id;
    this.change = change;
    this.hls = null;
    this.info = null;
    this.error = '';
    this.segments = [];
    this.sbOn = true;
    this.variants = [];
    this.lastSaved = 0;
    this.alive = true;
    this.onTime = () => this.tick();
    this.stalls = [];
    this.onWaiting = () => this.onStall();
    video.addEventListener('timeupdate', this.onTime);
    video.addEventListener('waiting', this.onWaiting);
    this.saver = setInterval(() => this.save(false), 10000);
  }

  async start(startAt) {
    pauseMusic();
    let info;
    try {
      info = await api.video(this.id);
    } catch (e) {
      this.error = e.message;
      return this.change();
    }
    if (!this.alive) return;
    this.info = info;
    if (adWait(info) > 2) toast(adWaitNote(info));
    api.sponsor(this.id).then((segs) => {
      if (!this.alive) return;
      const prefs = getSettings().sb;
      this.segments = segs.map((s) => ({ ...s, mode: prefs[s.category] || 'off', done: false })).filter((s) => s.mode !== 'off');
      this.change();
    });
    api.variants(this.id).then((v) => {
      this.variants = v;
      this.change();
    });
    let start = startAt;
    if (start == null && !info.live && info.position > 15 && (!info.duration || info.position < info.duration - 20)) {
      start = info.position;
      toast('Resumed at ' + fmtDuration(start));
    }
    this.attach(start || 0);
    this.change();
  }

  attach(start, profile, height, fps) {
    const s = getSettings();
    const v = this.video;
    this.codec = profile || BEST_PROFILE;
    // Kept here because Shaka sets the video's own rate to 0 while it buffers.
    this.speed = this.speed || s.speed || 1;
    v.playbackRate = this.speed;
    // A video played the TV way comes as DASH; the rest as HLS.
    const Engine = this.info.dash ? DashEngine : Hls;
    if ((this.info.dash || this.info.hls) && Engine.isSupported()) {
      const hls = (this.hls = new Engine({
        startPosition: start > 0 ? start : -1,
        maxBufferLength: 30,
        backBufferLength: 30,
        abrEwmaDefaultEstimate: 8000000,
        capLevelToPlayerSize: false,
      }));
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        // The server answers with the best format the video has, not always the one asked for.
        this.codec = profileOf(hls.levels.length && hls.levels[0].videoCodec) || this.codec;
        const want = height ? this.levelIndex(height, fps) : topLevel(hls.levels, screenCap());
        if (want >= 0) hls.currentLevel = want;
        v.play().catch(() => {});
        this.change();
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, () => this.change());
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => this.applyAudioPreference());
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => this.change());
      hls.on(Hls.Events.ERROR, (_, d) => this.onError(d));
      hls.loadSource(
        this.info.dash
          ? '/api/dash/' + this.id + '/manifest.mpd?codec=' + this.codec + '&max=' + (s.maxHeight || 0)
          : '/api/hls/' + this.id + '/master.m3u8?codec=' + this.codec + '&max=' + (s.maxHeight || 0) + '&audio=' + encodeURIComponent(s.audioLang || ''),
      );
      hls.attachMedia(v);
    } else {
      // Safari plays HLS itself.
      const src = this.info.hls
        ? '/api/hls/' + this.id + '/master.m3u8?codec=avc&max=' + (s.maxHeight || 0) + '&audio=' + encodeURIComponent(s.audioLang || '')
        : '/api/stream/' + this.id;
      v.src = src;
      if (start > 0) v.addEventListener('loadedmetadata', () => (v.currentTime = start), { once: true });
      v.play().catch(() => {});
    }
    this.applyCaptionPreference();
  }

  detach() {
    if (this.hls) this.hls.destroy();
    this.hls = null;
    this.video.querySelectorAll('track').forEach((t) => t.remove());
    this.video.removeAttribute('src');
    this.video.load();
  }

  onError(d) {
    if (!d.fatal) return;
    const t = this.video.currentTime;
    if (d.type === Hls.ErrorTypes.NETWORK_ERROR && !this.refreshed) {
      this.refreshed = true;
      api.video(this.id, true).then((info) => {
        this.info = info;
        this.detach();
        this.attach(t);
      });
    } else if (this.lastGood ? this.codec !== this.lastGood : FALLBACK[this.codec]) {
      const to = this.lastGood || FALLBACK[this.codec];
      toast('This browser cannot play ' + PROFILE_NAMES[this.codec] + '; trying ' + PROFILE_NAMES[to]);
      this.detach();
      this.attach(t, to);
    } else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !this.recovered) {
      this.recovered = true;
      this.hls.recoverMediaError();
    } else {
      this.error = 'This browser cannot play the stream';
      this.change();
    }
  }

  // onStall steps a held quality down when playback keeps running dry.
  onStall() {
    const v = this.video;
    if (!this.hls || this.hls.autoLevelEnabled || v.seeking || v.currentTime < 2 || !keepsStalling(this.stalls)) return;
    const levels = this.hls.levels;
    const lower = levelBelow(levels, this.hls.currentLevel);
    if (lower < 0) return;
    this.hls.currentLevel = lower;
    toast('Lowered to ' + levels[lower].height + 'p to stop buffering');
    this.change();
  }

  levelIndex(height, fps) {
    const levels = (this.hls && this.hls.levels) || [];
    let best = -1;
    levels.forEach((l, i) => {
      if (l.height !== height) return;
      if (best < 0 || Math.abs((l.frameRate || 0) - fps) < Math.abs((levels[best].frameRate || 0) - fps)) best = i;
    });
    return best;
  }

  // qualities lists every variant YouTube has, or the levels of the format
  // being played until that list arrives.
  qualities() {
    if (!this.hls) return [];
    if (this.variants.length) {
      return this.variants
        .slice()
        .sort((a, b) => b.height - a.height || PROFILE_RANK[b.profile] - PROFILE_RANK[a.profile] || b.fps - a.fps)
        .map((v) => ({ value: v.profile + '|' + v.height + '|' + v.fps, label: levelLabel(v.height, v.fps, v.profile) + ' · ' + PROFILE_NAMES[v.profile] }));
    }
    const seen = {};
    return this.hls.levels
      .map((l) => ({ value: this.codec + '|' + l.height + '|' + (l.frameRate || 0), label: levelLabel(l.height, l.frameRate || 0, this.codec) }))
      .filter((o) => !seen[o.label] && (seen[o.label] = true))
      .sort((a, b) => parseInt(b.value.split('|')[1], 10) - parseInt(a.value.split('|')[1], 10));
  }

  currentQuality() {
    if (!this.hls || this.hls.autoLevelEnabled) return 'auto';
    const l = this.hls.levels[this.hls.currentLevel];
    if (!l) return 'auto';
    const match = this.qualities().find((q) => {
      const [p, h] = q.value.split('|');
      return p === this.codec && parseInt(h, 10) === l.height;
    });
    return match ? match.value : 'auto';
  }

  setQuality(value) {
    if (value === 'auto') {
      this.hls.currentLevel = -1;
      return this.change();
    }
    const [profile, h, f] = value.split('|');
    const height = parseInt(h, 10);
    const fps = parseFloat(f);
    if (profile === this.codec) {
      const i = this.levelIndex(height, fps);
      if (i >= 0) this.hls.currentLevel = i;
      return this.change();
    }
    const t = this.video.currentTime;
    this.detach();
    this.attach(t, profile, height, fps);
  }

  audioTracks() {
    return (this.hls && this.hls.audioTracks) || [];
  }

  applyAudioPreference() {
    const tracks = this.audioTracks();
    const pref = getSettings().audioLang;
    let i = pref ? tracks.findIndex((t) => t.lang === pref || (t.lang || '').indexOf(pref + '-') === 0) : -1;
    if (i < 0) i = tracks.findIndex((t) => t.default);
    if (i < 0) i = tracks.findIndex((t) => /original/i.test(t.name || ''));
    if (i >= 0 && i !== this.hls.audioTrack) this.hls.audioTrack = i;
    this.change();
  }

  applyCaptionPreference() {
    const pref = getSettings().captions;
    const caps = this.info.captions || [];
    const pick = pref
      ? caps.find((c) => !c.auto && (c.lang === pref || c.lang.indexOf(pref + '-') === 0)) ||
        caps.find((c) => c.auto && (c.lang === pref + '-orig' || c.lang === pref))
      : null;
    this.setCaption(pick ? caps.indexOf(pick) : -1);
  }

  setCaption(i) {
    const v = this.video;
    v.querySelectorAll('track').forEach((t) => t.remove());
    this.caption = i;
    const c = (this.info.captions || [])[i];
    if (c) {
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.src = '/api/captions/' + this.id + '?lang=' + encodeURIComponent(c.lang) + (c.auto ? '&auto=1' : '');
      track.srclang = c.lang;
      track.label = c.name;
      v.appendChild(track);
      track.track.mode = 'showing';
    }
    this.change();
  }

  tick() {
    const v = this.video;
    if (!v.paused && !this.lastGood) this.lastGood = this.codec;
    if (!this.sbOn || v.paused) return;
    const t = v.currentTime;
    for (const s of this.segments) {
      if (s.mode === 'skip' && s.action === 'skip' && !s.done && t >= s.start && t < s.end - 0.5) {
        s.done = true;
        v.currentTime = s.end;
        toast('Skipped: ' + (SB_LABELS[s.category] || s.category));
        break;
      }
    }
  }

  seek(t) {
    this.segments.forEach((s) => {
      if (s.start >= t - 0.5) s.done = false;
    });
    this.video.currentTime = t;
  }

  save(force) {
    const info = this.info;
    if (!info || info.live) return;
    const pos = this.video.currentTime || 0;
    if (!force && (pos < 1 || Math.abs(pos - this.lastSaved) < 5)) return;
    this.lastSaved = pos;
    const entry = { id: info.id, title: info.title, channel: info.channel, channelId: info.channelId, duration: info.duration, position: pos };
    recordProgress(entry);
    api.watch({ id: info.id, position: pos, duration: info.duration }).catch(() => {});
  }

  destroy() {
    this.save(true);
    this.alive = false;
    clearInterval(this.saver);
    this.video.removeEventListener('timeupdate', this.onTime);
    this.video.removeEventListener('waiting', this.onWaiting);
    this.detach();
  }
}

function SeekMarks({ session, duration }) {
  if (!duration) return null;
  const info = session.info;
  const marks = session.segments;
  const chapters = (info && info.chapters) || [];
  if (!marks.length && chapters.length < 2) return null;
  return (
    <div
      class="seek-marks"
      title="SponsorBlock segments and chapters"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        session.seek(((e.clientX - r.left) / r.width) * duration);
      }}
    >
      {marks.map((s, i) => (
        <i
          key={i}
          class={'mark cat-' + s.category}
          title={SB_LABELS[s.category]}
          style={{ left: (s.start / duration) * 100 + '%', width: Math.max(0.4, ((s.end - s.start) / duration) * 100) + '%' }}
        />
      ))}
      {chapters.slice(1).map((c, i) => (
        <i key={'c' + i} class="tick" style={{ left: (c.start / duration) * 100 + '%' }} />
      ))}
    </div>
  );
}

export function WatchPage({ id, params }) {
  const videoRef = useRef(null);
  const sessionRef = useRef(null);
  const [, setTick] = useState(0);
  const [showMore, setShowMore] = useState(false);
  const [upNext, setUpNext] = useState([]);
  const [countdown, setCountdown] = useState(null);
  const change = () => setTick((t) => t + 1);

  useEffect(() => {
    const s = new Session(videoRef.current, id, change);
    sessionRef.current = s;
    s.start(params.t ? parseFloat(params.t) : undefined);
    setShowMore(false);
    setCountdown(null);
    return () => s.destroy();
  }, [id]);

  const session = sessionRef.current;
  const info = session && session.info;

  // Up next: the rest of the list this video was opened from, else the channel.
  useEffect(() => {
    const q = queueFor(id);
    if (q.index >= 0 && q.index < q.items.length - 1) {
      setUpNext(q.items.slice(q.index + 1, q.index + 21));
      return;
    }
    setUpNext([]);
    if (!info || !info.channelId) return;
    api
      .channel(info.channelId)
      .then((res) => setUpNext(res.items.filter((it) => it.id !== id).slice(0, 20)))
      .catch(() => {});
  }, [id, info && info.channelId]);

  // Autoplay counts down five seconds, cancellable.
  useEffect(() => {
    if (countdown == null) return;
    if (countdown <= 0) {
      playNext();
      return;
    }
    const t = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  function playNext() {
    const next = upNext[0];
    if (!next) return;
    setQueue(upNext, 0);
    if (params.song) swap('/watch/' + next.id + '?song=1&t=0');
    else navigate('/watch/' + next.id);
  }

  // toSong hands the video back to Now Playing at the same second.
  function toSong() {
    const cur = queueFor(id).items.find((it) => it.id === id) || {};
    const title = cur.title || (info && info.title) || '';
    const artist = cur.channel || (info && info.channel) || '';
    resumeSong({ type: 'song', id, title, artist, thumb: videoArt(id) }, videoRef.current.currentTime);
    swap('/music/now');
  }

  useEffect(() => {
    const v = videoRef.current;
    const ended = () => {
      if (session) session.save(true);
      if (params.song && upNext.length) playNext();
      else if (getSettings().autoplay && upNext.length) setCountdown(5);
    };
    v.addEventListener('ended', ended);
    return () => v.removeEventListener('ended', ended);
  }, [upNext, session]);

  // Desktop shortcuts, the familiar ones.
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.metaKey || e.ctrlKey) return;
      const v = videoRef.current;
      const k = e.key.toLowerCase();
      if (k === ' ' || k === 'k') v.paused ? v.play() : v.pause();
      else if (k === 'j' || e.key === 'ArrowLeft') session.seek(Math.max(0, v.currentTime - (k === 'j' ? 10 : 5)));
      else if (k === 'l' || e.key === 'ArrowRight') session.seek(v.currentTime + (k === 'l' ? 10 : 5));
      else if (k === 'f') document.fullscreenElement ? document.exitFullscreen() : v.requestFullscreen && v.requestFullscreen();
      else if (k === 'm') v.muted = !v.muted;
      else if (k === 'n' && e.shiftKey) playNext();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, upNext]);

  const duration = (info && info.duration) || (videoRef.current && videoRef.current.duration) || 0;
  const qualities = session ? session.qualities() : [];
  const tracks = session ? session.audioTracks() : [];
  const caps = (info && info.captions) || [];
  const subscribed = info && isSubscribed(info.channelId);
  const skips = session ? session.segments.filter((s) => s.mode === 'skip').length : 0;

  return (
    <div class="watch">
      <div class="watch-main">
        <div class="video-wrap">
          <video ref={videoRef} controls playsInline autoplay />
          {session && session.error && <div class="video-error">{session.error}</div>}
          {countdown != null && upNext[0] && (
            <div class="upnext-overlay">
              <div>Up next in {countdown}</div>
              <strong>{upNext[0].title}</strong>
              <div class="row-buttons">
                <button class="btn primary" onClick={playNext}>
                  Play now
                </button>
                <button class="btn" onClick={() => setCountdown(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
        {session && <SeekMarks session={session} duration={duration} />}

        <div class="player-bar">
          {params.song && (
            <div class="modes">
              <button onClick={toSong}>
                <MIcon name="music" size={18} /> <span>Song</span>
              </button>
              <span class="on">
                <MIcon name="movie" size={18} /> <span>Video</span>
              </span>
            </div>
          )}
          {session && session.hls && (
            <label class="pick">
              <span>Quality</span>
              <select value={session.currentQuality()} onChange={(e) => session.setQuality(e.currentTarget.value)}>
                <option value="auto">Auto</option>
                {qualities.map((q) => (
                  <option key={q.value} value={q.value}>
                    {q.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tracks.length > 1 && (
            <label class="pick">
              <span>Audio</span>
              <select value={session.hls.audioTrack} onChange={(e) => (session.hls.audioTrack = parseInt(e.currentTarget.value, 10))}>
                {tracks.map((t, i) => (
                  <option key={i} value={i}>
                    {t.name || t.lang}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label class="pick">
            <span>Speed</span>
            <select value={String((session && session.speed) || 1)} onChange={(e) => {
              session.speed = parseFloat(e.currentTarget.value);
              videoRef.current.playbackRate = session.speed;
              change();
            }}>
              {SPEEDS.map((s) => (
                <option key={s} value={String(s)}>
                  {s === 1 ? 'Normal' : s + 'x'}
                </option>
              ))}
            </select>
          </label>
          {caps.length > 0 && (
            <label class="pick">
              <span>Captions</span>
              <select value={session.caption == null ? -1 : session.caption} onChange={(e) => session.setCaption(parseInt(e.currentTarget.value, 10))}>
                <option value={-1}>Off</option>
                {caps.map((c, i) => (
                  <option key={i} value={i}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {session && (
            <button
              class={'chip' + (session.sbOn ? ' on' : '')}
              title="SponsorBlock"
              onClick={() => {
                session.sbOn = !session.sbOn;
                toast(session.sbOn ? 'SponsorBlock skipping on' : 'SponsorBlock skipping off');
                change();
              }}
            >
              SponsorBlock {session.sbOn ? (skips ? '· ' + skips : 'on') : 'off'}
            </button>
          )}
        </div>

        {info && (
          <div class="watch-info">
            <h1>{info.title}</h1>
            <div class="watch-meta">
              {[fmtViews(info.views), fmtAge(info.published), info.likes ? fmtCount(info.likes) + ' likes' : ''].filter(Boolean).join(' • ')}
            </div>
            <div class="watch-channel">
              <a href={'#/channel/' + info.channelId} class="watch-channel-name">
                {info.channel}
              </a>
              <button
                class={'btn' + (subscribed ? '' : ' primary')}
                onClick={async () => {
                  try {
                    const on = await toggleSub({ id: info.channelId, name: info.channel });
                    toast(on ? 'Subscribed to ' + info.channel : 'Unsubscribed');
                    change();
                  } catch (e) {
                    toast(e.message, 'error');
                  }
                }}
              >
                <Icon name={subscribed ? 'check' : 'plus'} size={18} /> {subscribed ? 'Subscribed' : 'Subscribe'}
              </button>
            </div>
            {info.description && (
              <div class={'description' + (showMore ? ' open' : '')} onClick={() => setShowMore(!showMore)}>
                {info.description}
                {!showMore && <span class="more">…more</span>}
              </div>
            )}
            {info.chapters.length > 1 && (
              <div class="chapters">
                <h3>Chapters</h3>
                {info.chapters.map((c, i) => (
                  <button key={i} class="chapter" onClick={() => session.seek(c.start)}>
                    <span>{fmtDuration(c.start)}</span> {c.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <aside class="watch-side">
        <h3>Up next</h3>
        <div class="side-list">
          {upNext.map((it, i) => (
            <VideoCard key={it.id} item={it} list={upNext} index={i} />
          ))}
        </div>
      </aside>
    </div>
  );
}
