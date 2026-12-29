import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../../web/src/api.js';
import { getAccount } from '../../web/src/state.js';
import { Avatar, Icon, SignIn } from './components.jsx';
import { navigate, useEvent, useRoute } from './lib.js';
import { ChannelPage, HistoryPage, HomePage, SearchPage, SubsPage } from './pages/browse.jsx';
import { SettingsPage } from './pages/settings.jsx';
import { WatchPage } from './pages/watch.jsx';
import { CollectionPage, MIcon, MiniPlayer, MusicPage, NowPlayingPage } from './pages/music.jsx';

const NAV = [
  ['/', 'Home', 'home'],
  ['/music', 'Music', 'music'],
  ['/subs', 'Subscriptions', 'subs'],
  ['/history', 'History', 'history'],
  ['/settings', 'Settings', 'settings'],
];

function SearchBox({ initial }) {
  const [q, setQ] = useState(initial || '');
  const [suggest, setSuggest] = useState([]);
  const [open, setOpen] = useState(false);
  const timer = useRef(null);
  useEffect(() => setQ(initial || ''), [initial]);
  const go = (text) => {
    const v = (text || '').trim();
    if (!v) return;
    setOpen(false);
    document.activeElement && document.activeElement.blur();
    navigate('/search?q=' + encodeURIComponent(v));
  };
  return (
    <form
      class="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(q);
      }}
    >
      <input
        type="search"
        placeholder="Search"
        value={q}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onInput={(e) => {
          const v = e.currentTarget.value;
          setQ(v);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => api.suggest(v).then(setSuggest).catch(() => {}), 200);
        }}
      />
      <button type="submit" class="icon-btn" aria-label="Search">
        <Icon name="search" />
      </button>
      {open && suggest.length > 0 && q && (
        <ul class="suggest">
          {suggest.slice(0, 8).map((s) => (
            <li key={s} onMouseDown={() => go(s)}>
              <Icon name="search" size={16} /> {s}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

export function App() {
  const route = useRoute();
  const [signIn, setSignIn] = useState(false);
  useEvent('ct:account');
  useEvent('ct:history');
  useEvent('ct:subs');
  const a = getAccount();
  const [first, second] = route.parts;
  const active = '/' + (first || '');

  let page;
  if (first === 'watch' && second) page = <WatchPage id={second} params={route.params} />;
  else if (first === 'channel' && second) page = <ChannelPage id={second} />;
  else if (first === 'music' && second === 'now') page = <NowPlayingPage />;
  else if (first === 'music' && second === 'b' && route.parts[2]) page = <CollectionPage id={route.parts[2]} />;
  else if (first === 'music') page = <MusicPage q={route.params.q || ''} />;
  else if (first === 'search') page = <SearchPage q={route.params.q || ''} />;
  else if (first === 'subs') page = <SubsPage tab={route.params.tab} />;
  else if (first === 'history') page = <HistoryPage />;
  else if (first === 'settings') page = <SettingsPage onSignIn={() => setSignIn(true)} />;
  else page = <HomePage key={'home' + a.signedIn} />;

  return (
    <div class={'app' + (first === 'watch' ? ' watching' : '') + (first === 'music' && second === 'now' ? ' now-playing' : '')}>
      <header class="top">
        <a class="logo" href="#/">
          <span class="logo-mark">
            <Icon name="play" />
          </span>
          <span class="logo-text">CouchTube</span>
        </a>
        <SearchBox initial={route.params.q} />
        <button class="account-btn" onClick={() => (a.signedIn ? navigate('/settings') : setSignIn(true))} title={a.signedIn ? a.name : 'Sign in'}>
          {a.signedIn ? (
            <Avatar src={a.avatar} name={a.name} size="34px" />
          ) : (
            <span class="btn primary small">
              <Icon name="person" size={18} />
              <span class="signin-label">Sign in</span>
            </span>
          )}
        </button>
      </header>
      <nav class="side">
        {NAV.map(([href, label, icon]) => (
          <a key={href} href={'#' + href} class={active === href ? 'on' : ''}>
            {icon === 'music' ? <MIcon name="music" /> : <Icon name={icon} />}
            <span>{label}</span>
          </a>
        ))}
      </nav>
      <main>{page}</main>
      {!(first === 'music' && second === 'now') && first !== 'watch' && <MiniPlayer />}
      <nav class="bottom">
        {NAV.map(([href, label, icon]) => (
          <a key={href} href={'#' + href} class={active === href ? 'on' : ''}>
            {icon === 'music' ? <MIcon name="music" /> : <Icon name={icon} />}
            <span>{label}</span>
          </a>
        ))}
      </nav>
      {signIn && <SignIn onClose={() => setSignIn(false)} />}
    </div>
  );
}
