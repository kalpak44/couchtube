import { useEffect, useState } from 'preact/hooks';
import { api } from '../../../web/src/api.js';
import { support } from '../../../web/src/media.js';
import { ROW_LANGS, SB_CATEGORIES, getAccount, getSettings, refreshAccount, rowLangName, setSetting } from '../../../web/src/state.js';
import { Avatar } from '../components.jsx';
import { toast } from '../lib.js';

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

function Select({ label, sub, value, options, onChange }) {
  return (
    <label class="setting">
      <span class="setting-text">
        <span>{label}</span>
        {sub && <small>{sub}</small>}
      </span>
      <select value={String(value)} onChange={(e) => onChange(e.currentTarget.value)}>
        {options.map(([v, l]) => (
          <option key={String(v)} value={String(v)}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function Toggle({ label, sub, value, onChange }) {
  return (
    <label class="setting">
      <span class="setting-text">
        <span>{label}</span>
        {sub && <small>{sub}</small>}
      </span>
      <input type="checkbox" class="switch" checked={value} onChange={(e) => onChange(e.currentTarget.checked)} />
    </label>
  );
}

export function SettingsPage({ onSignIn }) {
  const [, setTick] = useState(0);
  const [cast, setCast] = useState(null);
  const [newRow, setNewRow] = useState('');
  const [newName, setNewName] = useState('');
  // editing is the Home row the form changes, or null while it adds one.
  const [editing, setEditing] = useState(null);
  const [newLang, setNewLang] = useState('');
  const s = getSettings();
  const a = getAccount();
  const set = (k, v) => {
    setSetting(k, v);
    setTick((t) => t + 1);
  };
  useEffect(() => {
    api.castCode().then(setCast).catch(() => {});
  }, []);
  const sup = support();
  const yes = (v) => (v === null ? 'unknown' : v ? 'yes' : 'no');

  return (
    <div class="page settings">
      <h1 class="page-title">Settings</h1>

      <h2>Account and TV</h2>
      <div class="setting">
        <span class="setting-text">
          <span>YouTube account</span>
          <small>{a.signedIn ? 'Home, subscriptions and history come from your account' : 'Your recommendations, subscriptions and history'}</small>
        </span>
        {a.signedIn ? (
          <span class="account-row">
            <Avatar src={a.avatar} name={a.name} size="32px" />
            <span>{a.name || 'Signed in'}</span>
            <button
              class="btn"
              onClick={async () => {
                await api.signOut().catch(() => {});
                await refreshAccount().catch(() => {});
                window.dispatchEvent(new CustomEvent('ct:account'));
                toast('Signed out');
                setTick((t) => t + 1);
              }}
            >
              Sign out
            </button>
          </span>
        ) : (
          <button class="btn primary" onClick={onSignIn}>
            Sign in
          </button>
        )}
      </div>
      <div class="setting">
        <span class="setting-text">
          <span>Playback cookies</span>
          <small>
            {a.cookiesExpired
              ? 'YouTube signed these cookies out: export and upload new ones'
              : a.cookies
                ? 'Videos play as your YouTube account'
                : 'Needed when YouTube asks to confirm you’re not a bot: a cookies.txt exported from a signed-in browser'}
          </small>
        </span>
        <span class="row-buttons">
          <label class="btn primary">
            {a.cookies ? 'Replace' : 'Upload'}
            <input
              type="file"
              accept=".txt,text/plain"
              hidden
              onChange={async (e) => {
                const f = e.currentTarget.files[0];
                e.currentTarget.value = '';
                if (!f) return;
                try {
                  await api.setCookies(await f.text());
                  await refreshAccount();
                  toast('Cookies saved');
                } catch (err) {
                  toast(err.message);
                }
                setTick((t) => t + 1);
              }}
            />
          </label>
          {a.cookies && (
            <button
              class="btn"
              onClick={async () => {
                await api.clearCookies().catch(() => {});
                await refreshAccount().catch(() => {});
                toast('Cookies removed');
                setTick((t) => t + 1);
              }}
            >
              Remove
            </button>
          )}
        </span>
      </div>
      <div class="setting">
        <span class="setting-text">
          <span>Link with TV code</span>
          <small>{cast && cast.remotes.length ? 'Connected: ' + cast.remotes.join(', ') : 'In the YouTube app: Cast → Link with TV code'}</small>
        </span>
        <span class="tv-code">{cast ? (cast.online ? cast.code : 'Offline') : '…'}</span>
      </div>
      <div class="setting">
        <span class="setting-text">
          <span>TV interface</span>
          <small>The remote-control layout; this device is remembered</small>
        </span>
        <a class="btn" href="/?ui=tv">
          Open
        </a>
      </div>

      <h2>Playback</h2>
      <div class="setting">
        <span class="setting-text">
          <span>This screen</span>
          <small>
            H.264 {yes(sup.h264)} · VP9 {yes(sup.vp9)} · VP9 HDR {yes(sup.vp9hdr)} · AV1 {yes(sup.av1)} · HDR display {yes(sup.hdrScreen)}
          </small>
        </span>
        <span class="muted">{sup.pixels}</span>
      </div>
      <Select
        label="Starting quality"
        value={s.quality}
        options={[
          ['best', 'Best supported'],
          ['auto', 'Automatic'],
        ]}
        onChange={(v) => set('quality', v)}
      />
      <Select
        label="Maximum quality"
        value={s.maxHeight}
        options={[0, 2160, 1440, 1080, 720, 480].map((h) => [h, h ? h + 'p' : 'Automatic'])}
        onChange={(v) => set('maxHeight', parseInt(v, 10))}
      />
      <Select label="Preferred audio language" value={s.audioLang} options={LANGS} onChange={(v) => set('audioLang', v)} />
      <Select label="Captions" value={s.captions} options={[['', 'Off']].concat(LANGS.slice(1))} onChange={(v) => set('captions', v)} />
      <Select
        label="Default speed"
        value={s.speed}
        options={[0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => [v, v === 1 ? 'Normal' : v + 'x'])}
        onChange={(v) => set('speed', parseFloat(v))}
      />
      <Toggle label="Autoplay next video" value={s.autoplay} onChange={(v) => set('autoplay', v)} />

      <h2>SponsorBlock</h2>
      {SB_CATEGORIES.map(([cat, name]) => (
        <Select
          key={cat}
          label={
            <>
              <i class={'swatch cat-' + cat} /> {name}
            </>
          }
          value={s.sb[cat]}
          options={[
            ['skip', 'Skip automatically'],
            ['show', 'Show on the seek bar'],
            ['off', 'Ignore'],
          ]}
          onChange={(v) => set('sb', { ...getSettings().sb, [cat]: v })}
        />
      ))}

      <h2>Home rows</h2>
      {s.homeRows.map((r, i) => (
        <div class="setting" key={r.title + i}>
          <span class="setting-text">
            <span>{r.title}</span>
            <small>{r.type === 'search' ? r.q + (r.lang ? ' · ' + rowLangName(r.lang) : '') : r.type === 'subs' ? 'Subscriptions' : 'History'}</small>
          </span>
          <span class="row-buttons">
            <button
              class="btn small"
              disabled={i === 0}
              onClick={() => {
                const rows = s.homeRows.slice();
                rows.splice(i - 1, 0, rows.splice(i, 1)[0]);
                set('homeRows', rows);
              }}
            >
              ↑
            </button>
            <button
              class="btn small"
              disabled={i === s.homeRows.length - 1}
              onClick={() => {
                const rows = s.homeRows.slice();
                rows.splice(i + 1, 0, rows.splice(i, 1)[0]);
                set('homeRows', rows);
              }}
            >
              ↓
            </button>
            <button
              class="btn small"
              onClick={() => {
                setEditing(i);
                setNewName(r.title);
                setNewRow(r.q || '');
                setNewLang(r.lang || '');
              }}
            >
              Edit
            </button>
            <button
              class="btn small"
              onClick={() => {
                set('homeRows', s.homeRows.filter((_, j) => j !== i));
                setEditing(null);
              }}
            >
              Remove
            </button>
          </span>
        </div>
      ))}
      <form
        class="setting"
        onSubmit={(e) => {
          e.preventDefault();
          const q = newRow.trim();
          const row = editing != null && s.homeRows[editing];
          if (row) {
            if (row.type === 'search' && !q) return;
            const rows = s.homeRows.slice();
            rows[editing] = Object.assign({}, row, { title: newName.trim() || row.title }, row.type === 'search' ? { q, lang: newLang || undefined } : {});
            set('homeRows', rows);
            setEditing(null);
            setNewRow('');
            setNewName('');
            toast('Saved “' + rows[editing].title + '”');
            return;
          }
          if (!q) return;
          const title = newName.trim() || q.charAt(0).toUpperCase() + q.slice(1);
          set('homeRows', s.homeRows.concat([Object.assign({ type: 'search', title, q }, newLang ? { lang: newLang } : {})]));
          setNewLang('');
          setNewRow('');
          setNewName('');
          toast('Added “' + title + '” to Home');
        }}
      >
        <input class="text-input" placeholder="Row name" value={newName} onInput={(e) => setNewName(e.currentTarget.value)} />
        {!(editing != null && s.homeRows[editing] && s.homeRows[editing].type !== 'search') && (
          <input class="text-input" placeholder="Search" value={newRow} onInput={(e) => setNewRow(e.currentTarget.value)} />
        )}
        {!(editing != null && s.homeRows[editing] && s.homeRows[editing].type !== 'search') && (
          <select value={newLang} onChange={(e) => setNewLang(e.currentTarget.value)} title="Only videos titled in this language">
            {ROW_LANGS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        )}
        <button class="btn primary" type="submit">
          {editing != null ? 'Save' : 'Add'}
        </button>
        {editing != null && (
          <button
            class="btn"
            type="button"
            onClick={() => {
              setEditing(null);
              setNewRow('');
              setNewName('');
              setNewLang('');
            }}
          >
            Cancel
          </button>
        )}
      </form>
    </div>
  );
}
