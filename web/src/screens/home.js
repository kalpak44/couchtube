import { api } from '../api.js';
import { h } from '../dom.js';
import { currentFocus, focus } from '../nav.js';
import { getAccount, getSettings, historyList } from '../state.js';
import { row } from '../ui.js';
import { pixels, sharpArt, videoArt } from '../art.js';
import { debounce, fmtDuration, metaLine } from '../util.js';

function continueItems() {
  return historyList()
    .filter((e) => !e.live && e.position > 30 && (!e.duration || e.position < e.duration * 0.95))
    .slice(0, 20)
    .map((e) => ({ id: e.id, title: e.title, channel: e.channel, channelId: e.channelId, duration: e.duration }));
}

// Signed in, Continue watching and the subscription row come from the account.
function loadRow(def) {
  const signedIn = getAccount().signedIn;
  if (def.type === 'continue') {
    if (!signedIn) return Promise.resolve(continueItems());
    return api.accountFeed('history').then((res) => res.items.filter((i) => i.watched > 0.02 && i.watched < 0.95).slice(0, 20));
  }
  if (def.type === 'subs') {
    return (signedIn ? api.accountFeed('subscriptions').then((res) => res.items) : api.feed()).then((items) => items.slice(0, 30));
  }
  return api.search(def.q, 0, false, def.lang).then((res) => res.items);
}

export function homeScreen(ctx) {
  const heroImg = h('img', { class: 'hero-img', alt: '' });
  const heroTitle = h('h1', { class: 'hero-title' });
  const heroMeta = h('div', { class: 'hero-meta' });
  const hero = h(
    'div',
    { class: 'hero' },
    heroImg,
    h('div', { class: 'hero-shade' }),
    h('div', { class: 'hero-info' }, heroTitle, heroMeta),
  );
  const rows = h('div', { class: 'rows scroller', dataset: { scroll: 'row' } });
  const el = h('div', { class: 'screen home', dataset: { group: 'screen' } }, hero, rows);

  const setHero = debounce((item) => {
    heroImg.classList.remove('shown');
    heroImg.dataset.id = item.id;
    heroImg.onload = () => heroImg.classList.add('shown');
    sharpArt(videoArt(item.id), pixels(84), (url) => {
      if (heroImg.dataset.id === item.id) heroImg.src = url;
    });
    heroTitle.textContent = item.title;
    heroMeta.textContent = [item.channel, metaLine(item), item.duration ? fmtDuration(item.duration) : item.live ? 'LIVE' : '']
      .filter(Boolean)
      .join(' • ');
  }, 180);

  const rowOpts = { onPlay: ctx.play, onFocus: setHero };
  let continueRow = null;
  let heroSet = false;

  // settle moves the focus to a card once the placeholder or row that held it
  // is gone, unless the user already moved somewhere else.
  function settle() {
    const cur = currentFocus();
    if (cur && cur.isConnected && (!el.contains(cur) || cur.offsetParent)) return;
    const cards = Array.prototype.filter.call(rows.querySelectorAll('.card.focusable'), (c) => c.offsetParent);
    if (cards.length) focus(cards[0]);
  }

  function hide(r) {
    r.el.classList.add('hidden');
    settle();
  }

  function populate(r, items) {
    if (!items.length) return hide(r);
    r.el.classList.remove('hidden');
    r.setItems(items, rowOpts);
    if (!heroSet) {
      heroSet = true;
      setHero(items[0]);
    }
    settle();
  }

  getSettings().homeRows.forEach((def) => {
    const r = row(def.title);
    rows.appendChild(r.el);
    if (def.type === 'continue') continueRow = r;
    loadRow(def)
      .then((items) => populate(r, items))
      .catch(() => hide(r));
  });

  const onHistory = () => {
    if (!continueRow || getAccount().signedIn) return;
    const focused = currentFocus();
    if (focused && continueRow.el.contains(focused)) return;
    populate(continueRow, continueItems());
  };
  window.addEventListener('ct:history', onHistory);

  return {
    el,
    initialFocus() {
      return rows.querySelector('.card.focusable');
    },
    destroy() {
      window.removeEventListener('ct:history', onHistory);
    },
  };
}
