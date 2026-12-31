import { api } from './api.js';

export const SB_CATEGORIES = [
  ['sponsor', 'Sponsor'],
  ['selfpromo', 'Self-promotion'],
  ['interaction', 'Interaction reminder'],
  ['intro', 'Intro'],
  ['outro', 'Endcards and credits'],
  ['preview', 'Preview and recap'],
  ['music_offtopic', 'Non-music section'],
  ['filler', 'Filler tangent'],
  ['poi_highlight', 'Highlight'],
];

// ROW_LANGS limits a Home row's search to one language; the server keeps the
// titles written in it.
export const ROW_LANGS = [
  ['', 'Any language'],
  ['ru', 'Russian'],
  ['uk', 'Ukrainian'],
  ['bg', 'Bulgarian'],
  ['en', 'English'],
  ['de', 'German'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['pl', 'Polish'],
  ['tr', 'Turkish'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
  ['ar', 'Arabic'],
  ['hi', 'Hindi'],
];

export function rowLangName(lang) {
  const l = ROW_LANGS.filter((x) => x[0] === (lang || ''))[0];
  return l ? l[1] : lang;
}

export const DEFAULTS = {
  quality: 'best',
  maxHeight: 0,
  audioLang: '',
  speed: 1,
  autoplay: true,
  captions: '',
  sb: {
    sponsor: 'skip',
    selfpromo: 'skip',
    interaction: 'skip',
    intro: 'show',
    outro: 'show',
    preview: 'show',
    music_offtopic: 'skip',
    filler: 'show',
    poi_highlight: 'show',
  },
  homeRows: [
    { type: 'continue', title: 'Continue watching' },
    { type: 'subs', title: 'From your subscriptions' },
    { type: 'search', title: 'Music', q: 'official music video' },
    { type: 'search', title: 'Science and technology', q: 'science explained' },
    { type: 'search', title: 'Gaming', q: 'gaming' },
    { type: 'search', title: 'Podcasts', q: 'podcast full episode' },
    { type: 'search', title: 'Cooking', q: 'cooking recipe' },
  ],
};

let settings = clone(DEFAULTS);
let subs = [];
let account = { signedIn: false };
// Signed in, Subscribe buttons reflect the YouTube account, not the local list.
let accountSubs = null;

async function loadAccountSubs() {
  accountSubs = null;
  if (!account.signedIn) return;
  try {
    const res = await api.accountSubscribed();
    accountSubs = new Set(res.ids);
  } catch (e) {
    accountSubs = null;
  }
  window.dispatchEvent(new CustomEvent('ct:subs'));
}
const history = new Map();

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

export async function loadState() {
  const [s, sb, hist, acct] = await Promise.all([
    api.settings().catch(() => ({})),
    api.subs().catch(() => []),
    api.history().catch(() => []),
    api.account().catch(() => ({ signedIn: false })),
  ]);
  account = acct;
  loadAccountSubs();
  settings = Object.assign(clone(DEFAULTS), s);
  settings.sb = Object.assign(clone(DEFAULTS.sb), s.sb || {});
  subs = sb;
  hist.forEach((h) => history.set(h.id, h));
}

export function getAccount() {
  return account;
}

export async function refreshAccount() {
  const was = account.signedIn;
  account = await api.account();
  if (account.signedIn !== was) loadAccountSubs();
  return account;
}

export function getSettings() {
  return settings;
}

export function setSetting(key, value) {
  settings[key] = value;
  const patch = {};
  patch[key] = value;
  return api.saveSettings(patch).catch(() => {});
}

export function getSubs() {
  return subs;
}

export function isSubscribed(id) {
  if (account.signedIn && accountSubs) return accountSubs.has(id);
  return subs.some((s) => s.id === id);
}

export async function toggleSub(channel) {
  if (account.signedIn) {
    const on = !isSubscribed(channel.id);
    await api.accountSubscribe(channel.id, on);
    if (!accountSubs) accountSubs = new Set();
    if (on) accountSubs.add(channel.id);
    else accountSubs.delete(channel.id);
    return on;
  }
  if (isSubscribed(channel.id)) {
    subs = await api.unsubscribe(channel.id);
    return false;
  }
  subs = await api.subscribe({ id: channel.id, name: channel.name, avatar: channel.avatar || '' });
  return true;
}

export function historyEntry(id) {
  return history.get(id);
}

export function historyList() {
  return Array.from(history.values()).sort((a, b) => b.updated - a.updated);
}

export function recordProgress(entry) {
  api.progress(entry).catch(() => {});
  history.set(entry.id, Object.assign({ updated: Math.floor(Date.now() / 1000) }, entry));
  window.dispatchEvent(new CustomEvent('ct:history'));
}

export async function clearHistory() {
  await api.forget();
  history.clear();
  window.dispatchEvent(new CustomEvent('ct:history'));
}
