import { api } from '../api.js';
import { h, clear, icon } from '../dom.js';
import { openAccount } from '../account.js';
import { focus } from '../nav.js';
import { SB_CATEGORIES, getAccount, getSettings, setSetting } from '../state.js';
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

  // editing is the Home row whose name and search the two fields below change,
  // or null while they add a new row.
  let editing = null;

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
      const key = 'row.' + i;
      add(
        key,
        rowEl(r.title, r.type === 'search' ? r.q : r.type === 'subs' ? 'Subscriptions' : 'History', () =>
          openMenu({
            title: r.title,
            options: [
              { value: 'edit', label: r.type === 'search' ? 'Edit name and search' : 'Rename' },
              { value: 'up', label: 'Move up' },
              { value: 'down', label: 'Move down' },
              { value: 'remove', label: 'Remove' },
            ],
            onSelect: (v) => {
              if (v === 'edit') {
                editing = i;
                render('add-name');
                return;
              }
              const rows = getSettings().homeRows.slice();
              const [item] = rows.splice(i, 1);
              let at = i;
              if (v === 'up') at = Math.max(0, i - 1);
              if (v === 'down') at = Math.min(rows.length, i + 1);
              if (v !== 'remove') rows.splice(at, 0, item);
              setSetting('homeRows', rows);
              render('row.' + (v === 'remove' ? Math.max(0, i - 1) : at));
            },
          }),
        ),
      );
    });
    // A new row takes a name first, then the search that fills it; Edit fills the
    // same fields with a row's own.
    const edited = editing != null ? getSettings().homeRows[editing] : null;
    const nameInput = h('input', {
      class: 'setting-input focusable',
      type: 'text',
      value: edited ? edited.title : '',
      placeholder: edited ? 'Row name, then press OK' : 'New row: its name, then press OK',
      onActivate: () => {
        if (document.activeElement !== nameInput) return nameInput.focus();
        nameInput.blur();
        if (edited && edited.type !== 'search') return saveEdit('');
        focus(input);
        input.focus();
      },
    });
    const input = h('input', {
      class: 'setting-input focusable' + (edited && edited.type !== 'search' ? ' hidden' : ''),
      type: 'text',
      value: edited ? edited.q || '' : '',
      placeholder: edited ? 'Its search, then press OK to save' : 'Its search, then press OK to add the row',
      onActivate: () => {
        if (document.activeElement !== input) return input.focus();
        const q = input.value.trim();
        if (!q) return;
        input.blur();
        if (edited) return saveEdit(q);
        const title = nameInput.value.trim() || q.charAt(0).toUpperCase() + q.slice(1);
        const rows = getSettings().homeRows.concat([{ type: 'search', title, q }]);
        setSetting('homeRows', rows);
        toast('Added “' + title + '” to Home');
        render('add-name');
      },
    });
    function saveEdit(q) {
      const rows = getSettings().homeRows.slice();
      const row = Object.assign({}, rows[editing]);
      row.title = nameInput.value.trim() || row.title;
      if (row.type === 'search') row.q = q;
      rows[editing] = row;
      const key = 'row.' + editing;
      editing = null;
      setSetting('homeRows', rows);
      toast('Saved “' + row.title + '”');
      render(key);
    }
    if (edited) list.appendChild(h('div', { class: 'section-note' }, 'Editing “' + edited.title + '”'));
    add('add-name', nameInput);
    add('add', input);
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
