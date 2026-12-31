import { h, clear, icon } from './dom.js';
import { focus, pushLayer, popLayer } from './nav.js';
import { historyEntry } from './state.js';
import { artImg, videoArt } from './art.js';
import { fmtDuration, metaLine } from './util.js';

export function card(item, opts) {
  opts = opts || {};
  const hist = historyEntry(item.id);
  const progress = item.watched || (hist && hist.duration ? Math.min(1, hist.position / hist.duration) : 0);
  const img = artImg(videoArt(item.id), 20, 'card-img');
  const meta = opts.hideChannel ? metaLine(item) : [item.channel, metaLine(item)].filter(Boolean).join(' • ');
  const el = h(
    'div',
    { class: 'card focusable', onActivate: opts.onActivate, onFocus: opts.onFocus },
    h(
      'div',
      { class: 'card-thumb' },
      img,
      item.live
        ? h('span', { class: 'badge live' }, 'LIVE')
        : item.duration
          ? h('span', { class: 'badge' }, fmtDuration(item.duration))
          : null,
      progress > 0.02 ? h('div', { class: 'card-progress' }, h('div', { style: { width: progress * 100 + '%' } })) : null,
    ),
    h('div', { class: 'card-title' }, item.title),
    h('div', { class: 'card-meta' }, meta),
  );
  el.__item = item;
  return el;
}

// Placeholders of a Home row take the focus, so the menu closes while it loads.
function skeletons(n, cls) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(h('div', { class: 'card skeleton' + (cls ? ' ' + cls : '') }, h('div', { class: 'card-thumb' }), h('div', { class: 'card-title' })));
  }
  return out;
}

// row renders a titled horizontal strip that starts as placeholders.
export function row(title) {
  const track = h('div', { class: 'track' }, skeletons(6, 'focusable'));
  const el = h('section', { class: 'row', dataset: { group: 'row' } }, h('h2', { class: 'row-title' }, title), h('div', { class: 'row-viewport' }, track));
  return {
    el,
    setItems(items, opts) {
      clear(track);
      track.style.transform = '';
      items.forEach((item, i) =>
        track.appendChild(
          card(item, {
            onActivate: () => opts.onPlay(items, i),
            onFocus: opts.onFocus ? () => opts.onFocus(item) : null,
          }),
        ),
      );
    },
  };
}

// grid renders a wrapping list that asks for the next page as focus nears its end.
export function grid(opts) {
  const el = h('div', { class: 'grid', dataset: { group: 'grid' } });
  const items = [];
  let more = false;
  let loading = false;
  let page = 0;

  function addCards(list) {
    list.forEach((item) => {
      const index = items.length;
      items.push(item);
      el.appendChild(
        card(item, {
          hideChannel: opts.hideChannel,
          onActivate: () => opts.onPlay(items, index),
          onFocus: () => {
            if (more && !loading && index >= items.length - 10) loadNext();
          },
        }),
      );
    });
  }

  async function loadNext() {
    loading = true;
    try {
      const res = await opts.load(page);
      page++;
      more = !!res.more;
      addCards(res.items);
      return res.items.length;
    } catch (e) {
      toast(e.message, 'error');
      return 0;
    } finally {
      loading = false;
    }
  }

  return {
    el,
    items,
    // reset reloads from page 0, optionally with a new loader.
    async reset(load) {
      if (load) opts.load = load;
      clear(el);
      items.length = 0;
      page = 0;
      more = false;
      el.appendChild(h('div', { class: 'grid-skeleton' }, skeletons(5)));
      const loader = opts.load;
      if (!loader) {
        clear(el);
        return 0;
      }
      loading = true;
      let res;
      try {
        res = await loader(0);
      } catch (e) {
        clear(el);
        el.appendChild(h('div', { class: 'empty' }, e.message));
        loading = false;
        return 0;
      }
      if (opts.load !== loader) return 0;
      clear(el);
      page = 1;
      more = !!res.more;
      loading = false;
      if (!res.items.length) el.appendChild(h('div', { class: 'empty' }, opts.empty || 'Nothing here yet'));
      addCards(res.items);
      return res.items.length;
    },
  };
}

let toastHost = null;

export function toast(message, kind) {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts' });
    document.body.appendChild(toastHost);
  }
  const el = h('div', { class: 'toast' + (kind ? ' ' + kind : '') }, message);
  toastHost.appendChild(el);
  setTimeout(() => el.classList.add('out'), 2800);
  setTimeout(() => el.remove(), 3200);
}

export function button(label, iconName, onActivate, cls) {
  return h('div', { class: 'btn focusable' + (cls ? ' ' + cls : ''), onActivate }, iconName ? icon(iconName) : null, h('span', null, label));
}

export function spinner() {
  return h('div', { class: 'spinner' });
}

// openMenu shows a side panel of choices as its own navigation layer.
export function openMenu(opts) {
  const list = h('div', { class: 'menu-list scroller' });
  const panel = h(
    'div',
    { class: 'menu' + (opts.subtitle ? ' has-subtitle' : '') },
    h('div', { class: 'menu-title' }, opts.title),
    opts.subtitle ? h('div', { class: 'menu-subtitle' }, opts.subtitle) : null,
    list,
  );
  const el = h('div', { class: 'menu-backdrop' }, panel);
  let selected = null;
  opts.options.forEach((o) => {
    const isCurrent = o.value === opts.current;
    const item = h(
      'div',
      {
        class: 'menu-item focusable' + (isCurrent ? ' selected' : ''),
        onActivate: () => {
          close();
          opts.onSelect(o.value);
        },
      },
      h('span', { class: 'menu-label' }, o.label, o.sub ? h('small', null, o.sub) : null),
      isCurrent ? icon('check') : null,
    );
    if (isCurrent) selected = item;
    list.appendChild(item);
  });
  el.addEventListener('click', (e) => {
    if (e.target === el) close();
  });
  document.body.appendChild(el);
  const layer = {
    el,
    onBack: () => {
      close();
      return true;
    },
  };
  pushLayer(layer);
  focus(selected || list.firstElementChild);

  function close() {
    popLayer(layer);
    el.remove();
  }
  return close;
}
