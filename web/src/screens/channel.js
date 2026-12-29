import { api } from '../api.js';
import { h, icon, setIcon } from '../dom.js';
import { focus } from '../nav.js';
import { isSubscribed, toggleSub } from '../state.js';
import { grid, toast } from '../ui.js';
import { fmtCount } from '../util.js';

export function channelScreen(ctx, channelId) {
  let channel = null;
  let tab = 'videos';

  const banner = h('div', { class: 'channel-banner' });
  const avatar = h('div', { class: 'avatar large' });
  const name = h('h1', { class: 'channel-name' }, '…');
  const meta = h('div', { class: 'channel-meta' });
  const subIcon = icon('plus');
  const subLabel = h('span', null, 'Subscribe');
  const subBtn = h('div', { class: 'btn focusable primary disabled', onActivate: toggle }, subIcon, subLabel);
  const tabVideos = h('div', { class: 'chip focusable selected', onActivate: () => switchTab('videos') }, 'Videos');
  const tabLive = h('div', { class: 'chip focusable', onActivate: () => switchTab('streams') }, 'Live');
  const videos = grid({
    onPlay: ctx.play,
    hideChannel: true,
    empty: 'No videos',
    load: (page) => api.channel(channelId, tab, page),
  });

  const header = h(
    'div',
    { class: 'channel-header' },
    banner,
    h(
      'div',
      { class: 'channel-head-row' },
      avatar,
      h('div', { class: 'channel-titles' }, name, meta),
      h('div', { class: 'channel-actions', dataset: { group: 'actions' } }, subBtn, tabVideos, tabLive),
    ),
  );
  const el = h('div', { class: 'screen channel', dataset: { group: 'screen' } }, h('div', { class: 'scroller screen-body' }, header, videos.el));

  function syncSub() {
    const on = channel && isSubscribed(channel.id);
    setIcon(subIcon, on ? 'check' : 'plus');
    subLabel.textContent = on ? 'Subscribed' : 'Subscribe';
    subBtn.classList.toggle('primary', !on);
  }

  async function toggle() {
    if (!channel) return;
    try {
      const on = await toggleSub({ id: channel.id, name: channel.name, avatar: channel.avatar });
      toast(on ? 'Subscribed to ' + channel.name : 'Unsubscribed');
      syncSub();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function switchTab(next) {
    if (next === tab) return;
    tab = next;
    tabVideos.classList.toggle('selected', tab === 'videos');
    tabLive.classList.toggle('selected', tab === 'streams');
    videos.reset();
  }

  // The grid's first page also carries the channel's name and artwork.
  videos.reset((page) =>
    api.channel(channelId, tab, page).then((res) => {
      if (!channel) {
        channel = res;
        name.textContent = res.name;
        meta.textContent = res.subscribers ? fmtCount(res.subscribers) + ' subscribers' : '';
        if (res.avatar) avatar.appendChild(h('img', { src: res.avatar, alt: '' }));
        else avatar.textContent = (res.name || '?').charAt(0);
        if (res.banner) banner.style.backgroundImage = 'url("' + res.banner + '")';
        subBtn.classList.remove('disabled');
        syncSub();
        const firstCard = videos.el.querySelector('.card');
        setTimeout(() => focus(videos.el.querySelector('.card') || firstCard || subBtn), 0);
      }
      return res;
    }),
  );

  window.addEventListener('ct:subs', syncSub);
  return {
    el,
    initialFocus() {
      return videos.el.querySelector('.card') || tabVideos;
    },
    destroy() {
      window.removeEventListener('ct:subs', syncSub);
    },
  };
}
