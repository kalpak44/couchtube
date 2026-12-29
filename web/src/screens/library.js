import { api } from '../api.js';
import { h, icon } from '../dom.js';
import { clearHistory, getSubs, historyList } from '../state.js';
import { button, grid, toast } from '../ui.js';

export function subscriptionsScreen(ctx) {
  const track = h('div', { class: 'track' });
  getSubs().forEach((s) => {
    const avatar = h('div', { class: 'avatar' }, s.avatar ? h('img', { src: s.avatar, alt: '' }) : (s.name || '?').charAt(0));
    track.appendChild(
      h('div', { class: 'channel-chip focusable', onActivate: () => ctx.openChannel(s.id) }, avatar, h('div', { class: 'channel-chip-name' }, s.name)),
    );
  });
  const channels = h(
    'section',
    { class: 'row channels-row', dataset: { group: 'channels' } },
    h('h2', { class: 'row-title' }, 'Channels'),
    h('div', { class: 'row-viewport' }, track),
  );
  const feed = grid({
    onPlay: ctx.play,
    empty: 'Subscribe to channels from the player or a channel page, and their new videos appear here.',
    load: () => api.feed().then((items) => ({ items, more: false })),
  });
  const el = h(
    'div',
    { class: 'screen subs', dataset: { group: 'screen' } },
    h('div', { class: 'scroller screen-body' }, getSubs().length ? channels : null, h('h2', { class: 'section-title' }, 'Latest videos'), feed.el),
  );
  feed.reset();
  return {
    el,
    initialFocus() {
      return el.querySelector('.channel-chip, .card');
    },
  };
}

export function historyScreen(ctx) {
  const toItems = () =>
    historyList().map((e) => ({ id: e.id, title: e.title, channel: e.channel, channelId: e.channelId, duration: e.duration, live: e.live }));
  const list = grid({
    onPlay: ctx.play,
    empty: 'Nothing watched yet',
    load: () => Promise.resolve({ items: toItems(), more: false }),
  });
  const clearBtn = button('Clear history', 'trash', async () => {
    try {
      await clearHistory();
      toast('History cleared');
      list.reset();
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  const el = h(
    'div',
    { class: 'screen history', dataset: { group: 'screen' } },
    h('div', { class: 'scroller screen-body' }, h('div', { class: 'screen-head' }, h('h1', null, icon('history'), 'History'), clearBtn), list.el),
  );
  list.reset();
  return {
    el,
    initialFocus() {
      return el.querySelector('.card') || clearBtn;
    },
  };
}
