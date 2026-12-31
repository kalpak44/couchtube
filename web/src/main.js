import { h, clear, icon } from './dom.js';
import { activate, currentFocus, focus, focusFirst, move, onFocusChange, popLayer, pushLayer, topLayer } from './nav.js';
import { openAccount } from './account.js';
import { startCast } from './cast.js';
import { play, setPlayerHooks } from './player.js';
import { getAccount, loadState } from './state.js';
import { button } from './ui.js';
import { channelScreen } from './screens/channel.js';
import { homeScreen } from './screens/home.js';
import { historyScreen, subscriptionsScreen } from './screens/library.js';
import { searchScreen } from './screens/search.js';
import { musicHomeScreen, musicLibraryScreen, musicSearchScreen } from './screens/music.js';
import { musicState, onMusic, toggleMusic } from './music.js';
import { artImg } from './art.js';
import { openNowPlaying } from './nowplaying.js';
import { settingsScreen } from './screens/settings.js';

// Arrow keys, OK and the LG/Samsung remote codes, plus desktop equivalents.
const KEYS = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
  13: 'enter',
  27: 'back',
  461: 'back',
  10009: 'back',
  415: 'play',
  19: 'pause',
  179: 'playpause',
  10252: 'playpause',
  413: 'stop',
  417: 'ff',
  412: 'rw',
  228: 'ff',
  227: 'rw',
  33: 'pageup',
  34: 'pagedown',
};

// The app has two modes, like YouTube and YouTube Music, each with its own menu.
const MODES = {
  video: {
    name: 'CouchTube',
    mark: 'play',
    other: 'music',
    tabs: [
      ['home', 'Home', 'home', homeScreen],
      ['search', 'Search', 'search', searchScreen],
      ['subs', 'Subscriptions', 'subs', subscriptionsScreen],
      ['history', 'History', 'history', historyScreen],
      ['settings', 'Settings', 'settings', settingsScreen],
    ],
  },
  music: {
    name: 'Music',
    mark: 'music',
    other: 'video',
    tabs: [
      ['music', 'Home', 'home', musicHomeScreen],
      ['music-search', 'Search', 'search', musicSearchScreen],
      ['library', 'Library', 'library', musicLibraryScreen],
      ['settings', 'Settings', 'settings', settingsScreen],
    ],
  },
};
const MODE_KEY = 'ct.mode';
let mode = 'video';

const ctx = {
  play: (queue, index, opts) => play(queue, index, opts),
  openChannel: (id) => openScreen(channelScreen(ctx, id)),
  open: (screen) => openScreen(screen),
};

const stack = [];
let activeTab = null;
const host = h('main', { class: 'screens' });
let navItems = {};
const accountAvatar = h('span', { class: 'nav-avatar' });
const accountLabel = h('span', { class: 'nav-label' }, 'Sign in');
// The profile sits at the very bottom of the menu.
const accountItem = h(
  'div',
  { class: 'nav-item account-item focusable', onActivate: () => openAccount() },
  accountAvatar,
  accountLabel,
);
// While music plays, the menu shows it in both modes; OK opens Now Playing.
const nowArt = h('span', { class: 'nav-avatar now-art' });
const nowLabel = h('span', { class: 'nav-label' });
const nowItem = h('div', { class: 'nav-item now-item focusable hidden', onActivate: () => openNowPlaying(ctx) }, nowArt, nowLabel);
let nowId = null;
onMusic((s) => {
  nowItem.classList.toggle('hidden', !s.current);
  nowItem.classList.toggle('playing', s.playing);
  if (!s.current || s.current.id === nowId) return;
  nowId = s.current.id;
  while (nowArt.firstChild) nowArt.removeChild(nowArt.firstChild);
  if (s.current.thumb) nowArt.appendChild(artImg(s.current.thumb, 2.25));
  else nowArt.appendChild(icon('music'));
  nowLabel.textContent = s.current.title;
});

const logoMark = h('span', { class: 'logo-mark' });
const logoText = h('span', { class: 'logo-text' });
const switchIcon = h('span', { class: 'nav-avatar switch-icon' });
const switchLabel = h('span', { class: 'nav-label' });
const switchItem = h('div', { class: 'nav-item switch-item focusable', onActivate: () => setMode(MODES[mode].other, true) }, switchIcon, switchLabel);
const tabList = h('div', { class: 'nav-tabs' });

const sidebar = h(
  'nav',
  { class: 'sidebar', dataset: { group: 'sidebar', column: '1' } },
  h('div', { class: 'logo' }, logoMark, logoText),
  switchItem,
  tabList,
  nowItem,
  accountItem,
);
const shell = h('div', { class: 'app' }, sidebar, host);

function setMode(next, remember) {
  mode = MODES[next] ? next : 'video';
  if (remember) {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch (e) {
      // The mode is then only kept while the app is open.
    }
  }
  const m = MODES[mode];
  document.body.classList.toggle('music-mode', mode === 'music');
  clear(logoMark).appendChild(icon(m.mark));
  logoText.textContent = m.name;
  clear(switchIcon).appendChild(icon(MODES[m.other].mark));
  switchLabel.textContent = m.other === 'music' ? 'Switch to Music' : 'Switch to YouTube';
  clear(tabList);
  navItems = {};
  m.tabs.forEach(([key, label, iconName]) => {
    navItems[key] = h(
      'div',
      { class: 'nav-item focusable', onActivate: () => showTab(key, true) },
      icon(iconName),
      h('span', { class: 'nav-label' }, label),
    );
    tabList.appendChild(navItems[key]);
  });
  showTab(m.tabs[0][0], false, true);
}

function savedMode() {
  if (location.hash === '#/music') return 'music';
  try {
    return localStorage.getItem(MODE_KEY) || 'video';
  } catch (e) {
    return 'video';
  }
}

function renderAccount() {
  const a = getAccount();
  while (accountAvatar.firstChild) accountAvatar.removeChild(accountAvatar.firstChild);
  if (a.signedIn && a.avatar) accountAvatar.appendChild(h('img', { src: a.avatar, alt: '' }));
  else if (a.signedIn) accountAvatar.textContent = (a.name || '?').charAt(0).toUpperCase();
  else accountAvatar.appendChild(icon('person'));
  accountAvatar.classList.toggle('signed-in', !!a.signedIn);
  accountLabel.textContent = a.signedIn ? a.name || 'Signed in' : 'Sign in';
}

// Signing in or out changes what Home shows, so it is rebuilt.
window.addEventListener('ct:account', () => {
  renderAccount();
  if (['home', 'music', 'library'].indexOf(activeTab) >= 0) showTab(activeTab, false, true);
});

function enter(screen) {
  host.appendChild(screen.el);
  const target = screen.initialFocus && screen.initialFocus();
  if (target) focus(target);
  else focusFirst(screen.el);
}

function showTab(key, fromNav, rebuild) {
  if (!rebuild && key === activeTab && stack.length === 1) {
    if (fromNav) enterTop();
    return;
  }
  while (stack.length) {
    const s = stack.pop();
    if (s.destroy) s.destroy();
    s.el.remove();
  }
  activeTab = key;
  Object.keys(navItems).forEach((k) => navItems[k].classList.toggle('active', k === key));
  sidebar.__last = navItems[key];
  const screen = MODES[mode].tabs.filter((t) => t[0] === key)[0][3](ctx);
  stack.push(screen);
  enter(screen);
}

// enterTop returns to what was focused on the open screen, which Right from the
// expanded menu cannot find by position: the menu covers the content's left edge.
function enterTop() {
  const s = stack[stack.length - 1];
  const target = (s.el.__last && s.el.__last.isConnected && s.el.__last) || (s.initialFocus && s.initialFocus());
  if (target) focus(target);
  else focusFirst(s.el);
}

function openScreen(screen) {
  const top = stack[stack.length - 1];
  if (top) {
    top.lastFocus = currentFocus();
    top.el.classList.add('hidden');
  }
  stack.push(screen);
  enter(screen);
}

function popScreen() {
  if (stack.length <= 1) return false;
  const s = stack.pop();
  if (s.destroy) s.destroy();
  s.el.remove();
  const prev = stack[stack.length - 1];
  prev.el.classList.remove('hidden');
  if (prev.lastFocus && prev.lastFocus.isConnected) focus(prev.lastFocus);
  else focusFirst(prev.el);
  return true;
}

let lastBack = 0;

// The TV browser may deliver Back both as a key and as a history pop; the
// second one within a moment is the same press.
function back() {
  const now = Date.now();
  if (now - lastBack < 350) return;
  lastBack = now;
  const layer = topLayer();
  if (layer.onBack && layer.onBack()) return;
  if (sidebar.contains(currentFocus())) {
    confirmExit();
    return;
  }
  if (popScreen()) return;
  // As in YouTube's TV app, Back on a tab opens the menu on that tab.
  focus(navItems[activeTab]);
}

function confirmExit() {
  const stay = button('Stay', null, () => close());
  const leave = button('Exit', null, () => exitApp(), 'primary');
  const el = h(
    'div',
    { class: 'menu-backdrop' },
    h(
      'div',
      { class: 'dialog-panel' },
      h('h2', null, 'Exit CouchTube?'),
      h('div', { class: 'dialog-buttons', dataset: { group: 'dialog' } }, leave, stay),
    ),
  );
  document.body.appendChild(el);
  const layer = { el, onBack: () => (close(), true) };
  pushLayer(layer);
  focus(leave);

  function close() {
    popLayer(layer);
    el.remove();
  }
}

// TV platforms each have their own way to quit a web app; a plain browser tab
// can only be left by going back past this page.
function exitApp() {
  try {
    if (window.webOS && window.webOS.platformBack) return window.webOS.platformBack();
    if (window.tizen) return window.tizen.application.getCurrentApplication().exit();
  } catch (e) {
    // Fall through to leaving the page.
  }
  exiting = true;
  window.close();
  // Past the entry pushed at start to catch Back, to whatever opened the app.
  history.go(-2);
}

let exiting = false;

function typing() {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
}

let lastKeyAt = 0;

document.addEventListener('keydown', (e) => {
  let k = KEYS[e.keyCode];
  if (e.keyCode === 8 && !typing()) k = 'back';
  if (!k) return;
  lastKeyAt = Date.now();
  if (typing()) {
    if (k === 'left' || k === 'right') return;
    if (k === 'up' || k === 'down') document.activeElement.blur();
    if (k === 'back' && e.keyCode !== 27 && e.keyCode !== 461) return;
  }
  e.preventDefault();
  if (k === 'back') return back();
  const layer = topLayer();
  if (layer.onKey && layer.onKey(k, e)) return;
  // The remote's play button drives music while browsing.
  if ((k === 'play' || k === 'pause' || k === 'playpause') && musicState().current) return toggleMusic();
  if (k === 'right' && sidebar.contains(currentFocus()) && stack.length) return enterTop();
  if (k === 'up' || k === 'down' || k === 'left' || k === 'right') move(k);
  else if (k === 'enter') activate();
  else if (k === 'pagedown') move('down');
  else if (k === 'pageup') move('up');
});

// LG's Magic Remote is a pointer: hovering focuses, clicking activates, and the
// wheel steps through rows.
document.addEventListener('mousemove', (e) => {
  if (Date.now() - lastKeyAt < 400 || (!e.movementX && !e.movementY)) return;
  const el = e.target.closest && e.target.closest('.focusable');
  if (el && el !== currentFocus() && topLayer().el.contains(el)) focus(el, { noScroll: true });
});
document.addEventListener('click', (e) => {
  const el = e.target.closest && e.target.closest('.focusable');
  if (!el || !topLayer().el.contains(el)) return;
  focus(el, { noScroll: true });
  activate();
});
let lastWheel = 0;
document.addEventListener(
  'wheel',
  (e) => {
    const now = Date.now();
    if (now - lastWheel < 150) return;
    lastWheel = now;
    move(e.deltaY > 0 ? 'down' : 'up');
  },
  { passive: true },
);

window.addEventListener('popstate', () => {
  if (exiting) return;
  history.pushState({ couchtube: 1 }, '');
  back();
});

onFocusChange((el) => document.body.classList.toggle('nav-open', sidebar.contains(el)));

async function start() {
  document.body.appendChild(shell);
  pushLayer({ el: shell });
  history.pushState({ couchtube: 1 }, '');
  setPlayerHooks({ openChannel: ctx.openChannel });
  await loadState();
  renderAccount();
  setMode(savedMode());
  startCast();
  openDeepLink();
}

// #/watch/<id> and #/channel/<id> open straight into a video or a channel.
function openDeepLink() {
  const m = /^#\/(watch|channel)\/([\w@.-]+)/.exec(location.hash);
  if (!m) return;
  history.replaceState({ couchtube: 1 }, '', location.pathname);
  if (m[1] === 'watch') play([{ id: m[2], title: '' }], 0);
  else ctx.openChannel(m[2]);
}

start();
