import { api } from '../api.js';
import { h, clear, icon } from '../dom.js';
import { openAccount } from '../account.js';
import { focus, popLayer, pushLayer } from '../nav.js';
import { ROW_LANGS, SB_CATEGORIES, getAccount, getSettings, rowLangName, setSetting } from '../state.js';
import { openMenu, toast } from '../ui.js';
import { support } from '../player.js';

const HEIGHTS = [0, 2160, 1440, 1080, 720, 480];
const LANGS = [
  ['', 'Original'],
  ['en', 'English'],
  ['de', 'German'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['ru', 'Russian'],
  ['uk', 'Ukrainian'],
  ['bg', 'Bulgarian'],
  ['pl', 'Polish'],
  ['tr', 'Turkish'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['hi', 'Hindi'],
];
const SB_MODES = [
  { value: 'skip', label: 'Skip automatically' },
  { value: 'show', label: 'Show on the seek bar' },
  { value: 'off', label: 'Ignore' },
];

function label(list, value) {
  const hit = list.filter((o) => o.value === value)[0];
  return hit ? hit.label : String(value);
}

export function settingsScreen() {
  const list = h('div', { class: 'settings-list' });
  const el = h(
    'div',
    { class: 'screen settings', dataset: { group: 'screen' } },
    h('div', { class: 'scroller screen-body' }, h('div', { class: 'screen-head' }, h('h1', null, icon('settings'), 'Settings')), list),
  );

  function rowEl(title, value, onActivate, sub) {
    return h(
      'div',
      { class: 'setting focusable', onActivate },
      h('div', { class: 'setting-text' }, h('div', { class: 'setting-title' }, title), sub ? h('div', { class: 'setting-sub' }, sub) : null),
      h('div', { class: 'setting-value' }, value),
    );
  }

  function choose(title, key, options) {
    return () =>
      openMenu({
        title,
        options,
        current: getSettings()[key],
        onSelect: (v) => {
          setSetting(key, v);
          render(key);
        },
      });
  }

  // openRowEditor edits Home row i in a side panel, or adds one when i is null.
  function openRowEditor(i) {
    const rows = getSettings().homeRows;
    const row = i == null ? { type: 'search', title: '', q: '', lang: '' } : rows[i];
    let lang = row.lang || '';
    const field = (label, value, placeholder) => {
      const input = h('input', {
        class: 'setting-input editor-input focusable',
        type: 'text',
        value,
        placeholder,
        // OK opens the keyboard, and OK again moves on to the next field.
        onActivate: () => {
          if (document.activeElement !== input) return input.focus();
          input.blur();
          const all = [...list.querySelectorAll('.focusable')];
          focus(all[all.indexOf(input) + 1] || input);
        },
      });
      return [h('div', { class: 'editor-label' }, label), input];
    };
    const [nameLabel, name] = field('Name', row.title, 'Shown above the row');
    const [qLabel, q] = field('Search', row.q || '', 'What the row searches for');
    const langValue = h('small', null, rowLangName(lang));
    const langItem = h(
      'div',
      {
        class: 'menu-item focusable',
        onActivate: () =>
          openMenu({
            title: 'Language',
            subtitle: 'Only videos titled in this language',
            options: ROW_LANGS.map(([value, label]) => ({ value, label })),
            current: lang,
            onSelect: (v) => {
              lang = v;
              langValue.textContent = rowLangName(v);
              focus(langItem);
            },
          }),
      },
      h('span', { class: 'menu-label' }, 'Language', langValue),
    );
    const item = (label, fn, cls) => h('div', { class: 'menu-item focusable' + (cls ? ' ' + cls : ''), onActivate: fn }, h('span', { class: 'menu-label' }, label));
    const list = h('div', { class: 'menu-list scroller' });
    const isSearch = row.type === 'search';
    [nameLabel, name].forEach((e) => list.appendChild(e));
    if (isSearch) [qLabel, q, langItem].forEach((e) => list.appendChild(e));
    list.appendChild(item(i == null ? 'Add row' : 'Save', save, 'primary'));
    if (i != null) {
      list.appendChild(h('div', { class: 'menu-sep' }));
      list.appendChild(item('Move up', () => move(-1)));
      list.appendChild(item('Move down', () => move(1)));
      list.appendChild(item('Remove', () => move(0)));
    }
    const el = h('div', { class: 'menu-backdrop' }, h('div', { class: 'menu' }, h('div', { class: 'menu-title' }, i == null ? 'New row' : row.title), list));
    const layer = { el, onBack: () => (close(), true) };
    document.body.appendChild(el);
    pushLayer(layer);
    focus(name);

    function close() {
      popLayer(layer);
      el.remove();
    }
    function save() {
      const query = q.value.trim();
      if (isSearch && !query) {
        toast('Enter what the row searches for');
        return focus(q);
      }
      const next = Object.assign({}, row, { title: name.value.trim() || query.charAt(0).toUpperCase() + query.slice(1) || row.title });
      if (isSearch) {
        next.q = query;
        if (lang) next.lang = lang;
        else delete next.lang;
      }
      const all = getSettings().homeRows.slice();
      if (i == null) all.push(next);
      else all[i] = next;
      setSetting('homeRows', all);
      close();
      toast((i == null ? 'Added “' : 'Saved “') + next.title + '”');
      render('row.' + (i == null ? all.length - 1 : i));
    }
    // move shifts the row by dir, or removes it when dir is 0.
    function move(dir) {
      const all = getSettings().homeRows.slice();
      const [it] = all.splice(i, 1);
      const at = Math.max(0, Math.min(all.length, i + dir));
      if (dir) all.splice(at, 0, it);
      setSetting('homeRows', all);
      close();
      render('row.' + (dir ? at : Math.max(0, i - 1)));
    }
  }

  function render(focusKey) {
    const s = getSettings();
    clear(list);
    let refocus = null;
    const add = (key, el) => {
      el.dataset.key = key;
      if (key === focusKey) refocus = el;
      list.appendChild(el);
    };
    list.appendChild(h('h2', { class: 'section-title' }, 'Account and phone'));
    const acct = getAccount();
    add(
      'account',
      rowEl(
        'YouTube account',
        acct.signedIn ? h('span', { class: 'account-value' }, acct.avatar ? h('img', { src: acct.avatar, alt: '' }) : null, acct.name || 'Signed in') : 'Sign in',
        () => openAccount(() => render('account')),
        acct.signedIn ? 'Home, subscriptions and history come from your account' : 'Your recommendations, subscriptions, history and playlists',
      ),
    );
    const codeValue = h('span', { class: 'cast-code' }, '…');
    const codeSub = h('span', null, 'In the YouTube app on your phone: Cast → Link with TV code');
    const loadCode = () =>
      api
        .castCode()
        .then((c) => {
          codeValue.textContent = c.online ? c.code : 'Offline';
          codeSub.textContent = c.remotes.length
            ? 'Connected: ' + c.remotes.join(', ')
            : 'In the YouTube app on your phone: Cast → Link with TV code';
        })
        .catch(() => (codeValue.textContent = 'Unavailable'));
    add('cast', rowEl('Link with TV code', codeValue, loadCode, codeSub));
    loadCode();
    // For a device taken for a TV by mistake; the server remembers the choice.
    add('ui', rowEl('Phone and computer layout', 'Open', () => (location.href = '/?ui=web'), 'For browsers with a mouse or a touch screen'));

    list.appendChild(h('h2', { class: 'section-title' }, 'Playback'));
    const sup = support();
    const yes = (v) => (v === null ? 'unknown' : v ? 'yes' : 'no');
    add(
      'support',
      rowEl(
        'This screen',
        sup.pixels,
        () => {},
        'H.264 ' + yes(sup.h264) + ' · VP9 ' + yes(sup.vp9) + ' · VP9 HDR ' + yes(sup.vp9hdr) + ' · AV1 ' + yes(sup.av1) + ' · HDR display ' + yes(sup.hdrScreen),
      ),
    );
    const starts = [
      { value: 'best', label: 'Best supported', sub: 'The highest quality this TV can decode, lowered only if it keeps buffering' },
      { value: 'auto', label: 'Automatic', sub: 'Starts by bandwidth and adapts as it plays' },
    ];
    add('quality', rowEl('Starting quality', label(starts, s.quality), choose('Starting quality', 'quality', starts)));
    const heights = HEIGHTS.map((v) => ({ value: v, label: v ? v + 'p' : 'Automatic' }));
    add('maxHeight', rowEl('Maximum quality', label(heights, s.maxHeight), choose('Maximum quality', 'maxHeight', heights)));
    const langs = LANGS.map(([value, l]) => ({ value, label: l }));
    add('audioLang', rowEl('Preferred audio language', label(langs, s.audioLang), choose('Audio language', 'audioLang', langs), 'Picks a dubbed track when the video has one'));
    const caps = [{ value: '', label: 'Off' }].concat(LANGS.slice(1).map(([value, l]) => ({ value, label: l })));
    add('captions', rowEl('Captions', label(caps, s.captions), choose('Captions', 'captions', caps)));
    const speeds = [0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => ({ value: v, label: v === 1 ? 'Normal' : v + 'x' }));
    add('speed', rowEl('Default speed', label(speeds, s.speed), choose('Default speed', 'speed', speeds)));
    add(
      'autoplay',
      rowEl('Autoplay next video', s.autoplay ? 'On' : 'Off', () => {
        setSetting('autoplay', !getSettings().autoplay);
        render('autoplay');
      }),
    );

    list.appendChild(h('h2', { class: 'section-title' }, 'SponsorBlock'));
    SB_CATEGORIES.forEach(([cat, name]) => {
      const key = 'sb.' + cat;
      add(
        key,
        rowEl(name, h('span', null, h('i', { class: 'swatch cat-' + cat }), label(SB_MODES, s.sb[cat])), () =>
          openMenu({
            title: name,
            options: SB_MODES,
            current: getSettings().sb[cat],
            onSelect: (v) => {
              const sb = Object.assign({}, getSettings().sb);
              sb[cat] = v;
              setSetting('sb', sb);
              render(key);
            },
          }),
        ),
      );
    });

    list.appendChild(h('h2', { class: 'section-title' }, 'Home rows'));
    s.homeRows.forEach((r, i) => {
      const sub = r.type === 'search' ? r.q + (r.lang ? ' · ' + rowLangName(r.lang) : '') : r.type === 'subs' ? 'Subscriptions' : 'History';
      add('row.' + i, rowEl(r.title, sub, () => openRowEditor(i)));
    });
    add('add-row', rowEl('Add row', '', () => openRowEditor(null), 'A row of search results on Home'));
    if (refocus) focus(refocus);
  }

  render();
  return {
    el,
    initialFocus() {
      return list.querySelector('.setting');
    },
  };
}
