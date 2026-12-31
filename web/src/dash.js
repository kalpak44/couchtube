// DashEngine plays the server's DASH manifests through Shaka Player behind the
// part of hls.js's interface the players use, so the quality and audio menus,
// stall handling and format fallback work the same for both.
import shaka from 'shaka-player/dist/shaka-player.dash.js';

// hls.js's own event and error names, so the players' handlers match; importing
// hls.js here would bundle a second copy into the phone and desktop app.
const Hls = {
  Events: {
    MANIFEST_PARSED: 'hlsManifestParsed',
    LEVEL_SWITCHED: 'hlsLevelSwitched',
    AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
    AUDIO_TRACK_SWITCHED: 'hlsAudioTrackSwitched',
    ERROR: 'hlsError',
  },
  ErrorTypes: { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' },
};

let polyfilled = false;

export class DashEngine {
  static isSupported() {
    if (!polyfilled) {
      shaka.polyfill.installAll();
      polyfilled = true;
    }
    return shaka.Player.isBrowserSupported();
  }

  constructor(config) {
    DashEngine.isSupported();
    this.start = config && config.startPosition > 0 ? config.startPosition : undefined;
    this.handlers = {};
    this.player = new shaka.Player();
    this.player.configure({
      streaming: { bufferingGoal: 30, rebufferingGoal: 2, bufferBehind: 20 },
      abr: { defaultBandwidthEstimate: (config && config.abrEwmaDefaultEstimate) || 8000000 },
    });
    this.player.addEventListener('error', (e) => this.fail(e.detail));
    this.player.addEventListener('adaptation', () => this.switched());
    this.player.addEventListener('variantchanged', () => this.switched());
    this.levels = [];
    this.audioTracks = [];
    this.lastLevel = -1;
    this.lastAudio = -1;
  }

  on(event, fn) {
    (this.handlers[event] = this.handlers[event] || []).push(fn);
  }

  emit(event, data) {
    (this.handlers[event] || []).forEach((fn) => fn(event, data || {}));
  }

  loadSource(url) {
    this.url = url;
    this.begin();
  }

  attachMedia(media) {
    this.media = media;
    this.begin();
  }

  begin() {
    if (!this.url || !this.media || this.started) return;
    this.started = true;
    this.load(this.start);
  }

  load(start) {
    this.player
      .attach(this.media)
      .then(() => this.player.load(this.url, start))
      .then(() => {
        this.readTracks();
        this.emit(Hls.Events.MANIFEST_PARSED, { levels: this.levels });
        this.emit(Hls.Events.AUDIO_TRACKS_UPDATED, { audioTracks: this.audioTracks });
        this.switched();
      })
      .catch((err) => this.fail(err));
  }

  // readTracks lists one level per height and frame rate, lowest first like
  // hls.js, and one audio track per language.
  readTracks() {
    const seen = {};
    this.levels = this.player
      .getVideoTracks()
      .filter((t) => {
        const key = t.height + '/' + Math.round(t.frameRate || 0) + '/' + t.codecs;
        if (seen[key]) return false;
        seen[key] = true;
        return true;
      })
      .sort((a, b) => a.height - b.height || a.bandwidth - b.bandwidth)
      .map((t) => ({
        height: t.height,
        width: t.width,
        frameRate: t.frameRate || 0,
        bitrate: t.bandwidth,
        videoCodec: t.codecs,
        codecSet: (t.codecs || '').split('.')[0],
        videoRange: t.hdr && t.hdr !== 'SDR' ? 'PQ' : 'SDR',
        track: t,
      }));
    const langs = {};
    this.audioTracks = this.player.getAudioTracks().filter((t) => {
      if (langs[t.language]) return false;
      langs[t.language] = true;
      return true;
    });
    this.audioTracks.forEach((t) => {
      t.lang = t.language;
      t.name = t.label || t.language;
      t.default = t.primary || (t.roles || []).indexOf('main') >= 0;
    });
  }

  switched() {
    const level = this.currentLevel;
    if (level !== this.lastLevel) {
      this.lastLevel = level;
      this.emit(Hls.Events.LEVEL_SWITCHED, { level });
    }
    const audio = this.audioTrack;
    if (audio !== this.lastAudio) {
      this.lastAudio = audio;
      this.emit(Hls.Events.AUDIO_TRACK_SWITCHED, { id: audio });
    }
  }

  get autoLevelEnabled() {
    return this.player.getConfiguration().abr.enabled;
  }

  get currentLevel() {
    const active = this.player.getVideoTracks().filter((t) => t.active)[0];
    if (!active) return -1;
    let best = -1;
    this.levels.forEach((l, i) => {
      if (l.height === active.height && l.videoCodec === active.codecs && (best < 0 || Math.abs(l.frameRate - (active.frameRate || 0)) < 1)) best = i;
    });
    return best;
  }

  // Setting a level holds it, as in hls.js; -1 hands quality back to the
  // bandwidth estimate.
  set currentLevel(i) {
    if (i < 0 || !this.levels[i]) {
      this.player.configure({ abr: { enabled: true } });
    } else {
      this.player.configure({ abr: { enabled: false } });
      this.player.selectVideoTrack(this.levels[i].track, true, 2);
    }
    this.switched();
  }

  get loadLevel() {
    return this.currentLevel;
  }

  set loadLevel(i) {
    this.currentLevel = i;
  }

  get audioTrack() {
    const active = this.player.getAudioTracks().filter((t) => t.active)[0];
    if (!active) return -1;
    for (let i = 0; i < this.audioTracks.length; i++) if (this.audioTracks[i].language === active.language) return i;
    return -1;
  }

  set audioTrack(i) {
    const t = this.audioTracks[i];
    if (!t) return;
    this.player.selectAudioTrack(t, 2);
    this.switched();
  }

  // recoverMediaError reloads the stream where it stopped.
  recoverMediaError() {
    const t = this.media ? this.media.currentTime : undefined;
    this.player.load(this.url, t).catch((err) => this.fail(err));
  }

  fail(err) {
    const critical = !err || err.severity === undefined || err.severity === shaka.util.Error.Severity.CRITICAL;
    const network = err && err.category === shaka.util.Error.Category.NETWORK;
    this.emit(Hls.Events.ERROR, {
      fatal: critical,
      type: network ? Hls.ErrorTypes.NETWORK_ERROR : Hls.ErrorTypes.MEDIA_ERROR,
      details: 'shaka ' + (err && err.code),
      error: err,
    });
  }

  destroy() {
    this.player.destroy();
  }
}
