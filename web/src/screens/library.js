import { api } from '../api.js';
import { h, clear, icon } from '../dom.js';
import { focus } from '../nav.js';
import { clearHistory, getAccount, getSubs, historyList } from '../state.js';
import { button, grid, toast } from '../ui.js';

// paged turns YouTube's continuation tokens into the page numbers grid() asks for.
export function paged(fetchPage) {
  const tokens = [''];
  return (page) =>
    fetchPage(tokens[page] || '').then((res) => {
      tokens[page + 1] = res.next;
      return { items: res.items, more: !!res.next };
    });
}

function channelChip(ctx, ch) {
  const avatar = h('div', { class: 'avatar' }, ch.avatar ? h('img', { src: ch.avatar, alt: '' }) : (ch.name || '?').charAt(0));
  return h(
    'div',
    { class: 'channel-chip focusable', onActivate: () => ctx.openChannel(ch.id) },
    avatar,
    h('div', { class: 'channel-chip-name' }, ch.name),
  );
}

export function subscriptionsScreen(ctx) {
  const signedIn = getAccount().signedIn;
  let tab = 'videos';

  const videos = grid({
    onPlay: ctx.play,
    empty: signedIn
      ? 'No new videos from your subscriptions'
      : 'Subscribe to channels from the player or a channel page, and their new videos appear here.',
    load: signedIn
      ? paged((c) => api.accountFeed('subscriptions', c))
      : () => api.feed().then((items) => ({ items, more: false })),
  });

  const channels = h('div', { class: 'channel-grid', dataset: { group: 'channels' } });
  let channelNext = '';
  let channelLoading = false;
  async function loadChannels(first) {
    if (channelLoading) return;
    channelLoading = true;
    try {
      let list;
      if (signedIn) {
        const res = await api.accountChannels(first ? '' : channelNext);
        channelNext = res.next;
        list = res.channels;
      } else {
        list = getSubs();
        channelNext = '';
      }
      if (first) clear(channels);
      if (first && !list.length) channels.appendChild(h('div', { class: 'empty' }, 'No subscriptions yet'));
      list.forEach((ch, i) => {
        const chip = channelChip(ctx, ch);
        // Next page once focus nears the end.
        chip.__focus = () => {
          if (channelNext && i >= list.length - 12) loadChannels(false);
        };
        channels.appendChild(chip);
      });
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      channelLoading = false;
    }
  }

  const tabVideos = h('div', { class: 'chip focusable selected', onActivate: () => switchTab('videos') }, 'Videos');
  const tabChannels = h('div', { class: 'chip focusable', onActivate: () => switchTab('channels') }, 'Channels');
  const body = h('div', { class: 'tab-body' }, videos.el);

  function switchTab(next) {
    if (next === tab) return;
    tab = next;
    tabVideos.classList.toggle('selected', tab === 'videos');
    tabChannels.classList.toggle('selected', tab === 'channels');
    clear(body);
    body.appendChild(tab === 'videos' ? videos.el : channels);
    if (tab === 'channels' && !channels.firstChild) loadChannels(true);
  }

  const el = h(
    'div',
    { class: 'screen subs', dataset: { group: 'screen' } },
    h(
      'div',
      { class: 'scroller screen-body' },
      h(
        'div',
        { class: 'screen-head' },
        h('h1', null, icon('subs'), 'Subscriptions'),
        h('div', { class: 'tabs', dataset: { group: 'tabs' } }, tabVideos, tabChannels),
      ),
      body,
    ),
  );
  videos.reset().then(() => {
    // Land on the first video, unless the user has already moved on.
    const first = videos.el.querySelector('.card');
    if (first && tab === 'videos' && document.querySelector('.focused') === tabVideos) focus(first);
  });
  return {
    el,
    initialFocus() {
      return tabVideos;
    },
  };
}

export function historyScreen(ctx) {
  const signedIn = getAccount().signedIn;
  const local = () =>
    historyList().map((e) => ({ id: e.id, title: e.title, channel: e.channel, channelId: e.channelId, duration: e.duration, live: e.live }));
  const list = grid({
    onPlay: ctx.play,
    empty: 'Nothing watched yet',
    load: signedIn ? paged((c) => api.accountFeed('history', c)) : () => Promise.resolve({ items: local(), more: false }),
  });
  // A signed-in history lives in the YouTube account, where it is managed.
  const clearBtn = signedIn
    ? null
    : button('Clear history', 'trash', async () => {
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
    h(
      'div',
      { class: 'scroller screen-body' },
      h(
        'div',
        { class: 'screen-head' },
        h('h1', null, icon('history'), 'History', signedIn ? h('small', { class: 'head-note' }, 'from your YouTube account') : null),
        clearBtn,
      ),
      list.el,
    ),
  );
  list.reset().then(() => {
    const first = list.el.querySelector('.card');
    if (first) focus(first);
  });
  return {
    el,
    initialFocus() {
      return el.querySelector('.card') || clearBtn;
    },
  };
}
