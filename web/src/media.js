// Format choice shared by the TV and web apps: what the browser reports it can
// decode decides which codec family the server is asked for.
import { getSettings } from './state.js';

const nativeIsTypeSupported =
  window.MediaSource && window.MediaSource.isTypeSupported ? window.MediaSource.isTypeSupported.bind(window.MediaSource) : null;

export function canPlay(codecs) {
  return !!(nativeIsTypeSupported && nativeIsTypeSupported('video/mp4; codecs="' + codecs + '"'));
}

// Browsers, TV ones above all, often under-report their decoders, and hls.js drops every level
// the browser rejects. With "Show all qualities" on, video codecs are taken as
// playable; one that really is not fails, and the player falls back.
if (nativeIsTypeSupported) {
  window.MediaSource.isTypeSupported = (type) =>
    (getSettings().forceAll && /^video\/mp4/.test(type)) || nativeIsTypeSupported(type);
}

export const PROFILE_RANK = { hdr: 3, vp9: 2, av1: 1, avc: 0 };
export const PROFILE_NAMES = { hdr: 'VP9 HDR', vp9: 'VP9', av1: 'AV1', avc: 'H.264' };

// An unknown media query reads "not all"; older TV browsers then get the
// benefit of the doubt and rely on decoder support alone.
function hdrScreen() {
  if (!window.matchMedia) return true;
  const q = window.matchMedia('(dynamic-range: high)');
  return q.media === 'not all' ? true : q.matches;
}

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

export const CODEC_NAMES = { hdr: 'HDR (VP9.2), up to 4K', vp9: 'VP9, up to 4K', avc: 'H.264, up to 1080p' };

// pickCodec also says why, so a missing 4K or HDR option can be explained.
export function pickCodecReason(pref) {
  const s = support();
  const codec = pickCodec(pref);
  let why = '';
  if (codec === 'avc' && pref !== 'avc') why = 'this browser reports no VP9 decoding';
  else if (codec === 'vp9' && (pref === 'hdr' || pref === 'auto' || !pref)) {
    why = !s.vp9hdr ? 'this browser reports no VP9 HDR decoding' : 'the screen reports no HDR; set Video format to HDR to force it';
  }
  return { codec, why };
}

export function pickCodec(pref) {
  const hdr = canPlay('vp09.02.51.10.01.09.16.09.00');
  const vp9 = canPlay('vp09.00.51.08');
  if (pref === 'hdr') return hdr ? 'hdr' : vp9 ? 'vp9' : 'avc';
  if (pref === 'vp9') return vp9 ? 'vp9' : 'avc';
  if (pref === 'avc') return 'avc';
  return hdr && hdrScreen() ? 'hdr' : vp9 ? 'vp9' : 'avc';
}

