// Format choice shared by the TV and web apps. The best format is always asked
// for, whatever the browser reports, and one it cannot decode steps down.

const nativeIsTypeSupported =
  window.MediaSource && window.MediaSource.isTypeSupported ? window.MediaSource.isTypeSupported.bind(window.MediaSource) : null;

export function canPlay(codecs) {
  return !!(nativeIsTypeSupported && nativeIsTypeSupported('video/mp4; codecs="' + codecs + '"'));
}

// Browsers, TV ones above all, often under-report their decoders, and hls.js
// drops every level the browser rejects, so video codecs are taken as playable;
// one that really is not fails, and the player steps down to the next format.
if (nativeIsTypeSupported) {
  window.MediaSource.isTypeSupported = (type) => /^video\/mp4/.test(type) || nativeIsTypeSupported(type);
}

export const PROFILE_RANK = { hdr: 3, vp9: 2, av1: 1, avc: 0 };
export const PROFILE_NAMES = { hdr: 'VP9 HDR', vp9: 'VP9', av1: 'AV1', avc: 'H.264' };

// support reports what this browser says it can decode and display, which is
// what decides the format; shown in Settings and the Quality menu.
export function support() {
  const q = window.matchMedia && window.matchMedia('(dynamic-range: high)');
  return {
    h264: canPlay('avc1.640033'),
    vp9: canPlay('vp09.00.51.08'),
    vp9hdr: canPlay('vp09.02.51.10.01.09.16.09.00'),
    av1: canPlay('av01.0.12M.10'),
    hdrScreen: !q || q.media === 'not all' ? null : q.matches,
    pixels: Math.round(screen.width * (window.devicePixelRatio || 1)) + '×' + Math.round(screen.height * (window.devicePixelRatio || 1)),
  };
}

// The format asked for first, and the next one to try when a format fails to decode.
export const BEST_PROFILE = 'hdr';
export const FALLBACK = { hdr: 'vp9', vp9: 'avc', av1: 'avc' };

// profileOf names the format of a level's video codec, as the server does.
export function profileOf(codec) {
  if (!codec) return '';
  // Some streams carry the short names, vp9 and vp9.2, instead of vp09.xx.
  if (codec.indexOf('vp09.02') === 0 || codec.indexOf('vp9.2') === 0) return 'hdr';
  if (codec.indexOf('vp09') === 0 || codec.indexOf('vp9') === 0) return 'vp9';
  if (codec.indexOf('av01') === 0) return 'av1';
  return 'avc';
}

// adWait is how many seconds remain before YouTube serves a video's streams:
// it holds them for the pre-roll ads it would have played.
export function adWait(info) {
  return Math.ceil((info.availableAt || 0) - Date.now() / 1000);
}

export function adWaitNote(info) {
  return 'Starts in ' + adWait(info) + ' s: YouTube holds it for its ad time';
}

// topLevel is the best of a stream's levels: the tallest, then the smoothest,
// then the highest bitrate. A cap leaves out levels whose short side exceeds it.
export function topLevel(levels, cap) {
  let best = -1;
  levels.forEach((l, i) => {
    if (cap && Math.min(l.width || l.height, l.height) > cap) return;
    const b = levels[best];
    if (!b || (l.height - b.height || (l.frameRate || 0) - (b.frameRate || 0) || l.bitrate - b.bitrate) > 0) best = i;
  });
  return best < 0 && cap && levels.length ? 0 : best;
}

// levelBelow is the best level shorter than level i, or -1.
export function levelBelow(levels, i) {
  const cur = levels[i];
  let lower = -1;
  if (!cur) return lower;
  levels.forEach((l, n) => {
    const b = levels[lower];
    if (l.height < cur.height && (!b || l.height > b.height || (l.height === b.height && l.bitrate > b.bitrate))) lower = n;
  });
  return lower;
}

// keepsStalling counts one stall and tells when three fall within 20 seconds.
export function keepsStalling(times) {
  const now = Date.now();
  while (times.length && now - times[0] >= 20000) times.shift();
  times.push(now);
  if (times.length < 3) return false;
  times.length = 0;
  return true;
}
