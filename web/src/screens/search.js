import { api } from '../api.js';
import { h, clear, icon } from '../dom.js';
import { focus } from '../nav.js';
import { grid } from '../ui.js';
import { debounce } from '../util.js';

export function searchScreen(ctx) {
  const input = h('input', {
    class: 'search-input focusable',
    type: 'search',
    placeholder: 'Search videos and channels',
    autocomplete: 'off',
    onActivate: () => {
      // The first press opens the TV keyboard; the next one submits.
      if (document.activeElement !== input) input.focus();
      else submit(input.value);
    },
  });
  const chipsTrack = h('div', { class: 'track' });
  const chips = h('div', { class: 'chips row', dataset: { group: 'chips' } }, h('div', { class: 'row-viewport' }, chipsTrack));
  const heading = h('h2', { class: 'section-title' });
  const results = grid({
    onPlay: ctx.play,
    empty: 'No results',
    load: null,
  });
  const body = h(
    'div',
    { class: 'scroller screen-body' },
    h('div', { class: 'search-bar' }, icon('search'), input),
    chips,
    heading,
    results.el,
  );
  const el = h('div', { class: 'screen search', dataset: { group: 'screen' } }, body);

  function showChips(list, label) {
    clear(chipsTrack);
    chipsTrack.style.transform = '';
    if (label && list.length) chipsTrack.appendChild(h('div', { class: 'chip-label' }, label));
    list.forEach((q) => chipsTrack.appendChild(h('div', { class: 'chip focusable', onActivate: () => submit(q) }, q)));
  }

  const suggest = debounce(async () => {
    const q = input.value.trim();
    if (!q) return showRecent();
    const list = await api.suggest(q).catch(() => []);
    if (input.value.trim() === q) showChips(list.slice(0, 10));
  }, 250);
  input.addEventListener('input', suggest);

  async function showRecent() {
    const list = await api.searches().catch(() => []);
    showChips(list, list.length ? 'Recent' : '');
  }

  async function submit(q) {
    q = (q || '').trim();
    if (!q) return;
    input.value = q;
    input.blur();
    heading.textContent = 'Results for “' + q + '”';
    const loaded = await results.reset((page) => api.search(q, page, page === 0));
    const firstCard = results.el.querySelector('.card');
    if (loaded && firstCard) focus(firstCard);
  }

  showRecent();

  return {
    el,
    initialFocus() {
      return input;
    },
  };
}
