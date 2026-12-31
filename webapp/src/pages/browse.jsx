import { useEffect, useState } from 'preact/hooks';
import { api } from '../../../web/src/api.js';
import { getAccount, getSettings, getSubs, historyList, isSubscribed, toggleSub, clearHistory } from '../../../web/src/state.js';
import { fmtCount } from '../../../web/src/util.js';
import { Avatar, ChannelTile, Icon, Skeletons, VideoCard, VideoGrid } from '../components.jsx';
import { pagedTokens, toast, useAsync, usePaged } from '../lib.js';

// --- Home ------------------------------------------------------------------------------

function continueLocal() {
  return historyList()
    .filter((e) => !e.live && e.position > 30 && (!e.duration || e.position < e.duration * 0.95))
    .slice(0, 20)
    .map((e) => ({ id: e.id, title: e.title, channel: e.channel, channelId: e.channelId, duration: e.duration }));
}

function loadRow(def) {
  const signedIn = getAccount().signedIn;
  if (def.type === 'continue') {
    if (!signedIn) return Promise.resolve(continueLocal());
    return api.accountFeed('history').then((r) => r.items.filter((i) => i.watched > 0.02 && i.watched < 0.95).slice(0, 20));
  }
  if (def.type === 'subs') {
    return (signedIn ? api.accountFeed('subscriptions').then((r) => r.items) : api.feed()).then((items) => items.slice(0, 30));
  }
  return api.search(def.q, 0, false, def.lang).then((r) => r.items);
}

function Row({ def }) {
  const { data, loading } = useAsync(() => loadRow(def), [def.title, def.q, def.type]);
  if (!loading && (!data || !data.length)) return null;
  return (
    <section class="row">
      <h2>{def.title}</h2>
      {loading ? (
        <Skeletons n={6} row />
      ) : (
        <div class="row-scroll">
          {data.map((it, i) => (
            <VideoCard key={it.id} item={it} list={data} index={i} />
          ))}
        </div>
      )}
    </section>
  );
}

export function HomePage() {
  return (
    <div class="page">
      {getSettings().homeRows.map((def) => (
        <Row key={def.title + (def.q || '')} def={def} />
      ))}
    </div>
  );
}

// --- Search ----------------------------------------------------------------------------

export function SearchPage({ q }) {
  const paged = usePaged((page) => (q ? api.search(q, page, page === 0) : Promise.resolve({ items: [], more: false })), q);
  const [recent, setRecent] = useState([]);
  useEffect(() => {
    if (!q) api.searches().then(setRecent).catch(() => {});
  }, [q]);
  if (!q) {
    return (
      <div class="page">
        <h1 class="page-title">Search</h1>
        {recent.length > 0 && (
          <div class="chips">
            {recent.map((r) => (
              <a key={r} class="chip" href={'#/search?q=' + encodeURIComponent(r)}>
                {r}
              </a>
            ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <div class="page">
      <h1 class="page-title">Results for “{q}”</h1>
      <VideoGrid items={paged.items} paged={paged} empty="No results" />
    </div>
  );
}

// --- Channel ---------------------------------------------------------------------------

export function ChannelPage({ id }) {
  const [tab, setTab] = useState('videos');
  const [head, setHead] = useState(null);
  const [, setTick] = useState(0);
  const paged = usePaged(
    (page) =>
      api.channel(id, tab, page).then((res) => {
        if (page === 0) setHead(res);
        return res;
      }),
    id + tab,
  );
  const on = head && isSubscribed(head.id);
  return (
    <div class="page channel">
      <div class="channel-banner" style={head && head.banner ? { backgroundImage: 'url("' + head.banner + '")' } : null} />
      <div class="channel-head">
        <Avatar src={head && head.avatar} name={head ? head.name : '…'} size="96px" />
        <div class="channel-titles">
          <h1>{head ? head.name : '…'}</h1>
          {head && head.subscribers > 0 && <div class="muted">{fmtCount(head.subscribers)} subscribers</div>}
        </div>
        {head && (
          <button
            class={'btn' + (on ? '' : ' primary')}
            onClick={async () => {
              try {
                const now = await toggleSub({ id: head.id, name: head.name, avatar: head.avatar });
                toast(now ? 'Subscribed to ' + head.name : 'Unsubscribed');
                setTick((t) => t + 1);
              } catch (e) {
                toast(e.message, 'error');
              }
            }}
          >
            <Icon name={on ? 'check' : 'plus'} size={18} /> {on ? 'Subscribed' : 'Subscribe'}
          </button>
        )}
      </div>
      <div class="tabs">
        <button class={'tab' + (tab === 'videos' ? ' on' : '')} onClick={() => setTab('videos')}>
          Videos
        </button>
        <button class={'tab' + (tab === 'streams' ? ' on' : '')} onClick={() => setTab('streams')}>
          Live
        </button>
      </div>
      <VideoGrid items={paged.items} paged={paged} hideChannel empty="No videos" />
    </div>
  );
}

// --- Subscriptions ---------------------------------------------------------------------

export function SubsPage({ tab }) {
  const signedIn = getAccount().signedIn;
  const current = tab === 'channels' ? 'channels' : 'videos';
  const videos = usePaged(
    signedIn ? pagedTokens((c) => api.accountFeed('subscriptions', c)) : () => api.feed().then((items) => ({ items, more: false })),
    'videos' + signedIn,
  );
  const channels = usePaged(
    signedIn ? pagedTokens((c) => api.accountChannels(c)) : () => Promise.resolve({ items: getSubs(), more: false }),
    'channels' + signedIn + current,
  );
  return (
    <div class="page">
      <div class="page-head">
        <h1 class="page-title">Subscriptions</h1>
        <div class="tabs">
          <a class={'tab' + (current === 'videos' ? ' on' : '')} href="#/subs">
            Videos
          </a>
          <a class={'tab' + (current === 'channels' ? ' on' : '')} href="#/subs?tab=channels">
            Channels
          </a>
        </div>
      </div>
      {current === 'videos' ? (
        <VideoGrid items={videos.items} paged={videos} empty={signedIn ? 'No new videos' : 'Subscribe to channels and their new videos appear here.'} />
      ) : (
        <>
          <div class="channel-grid">
            {channels.items.map((ch) => (
              <ChannelTile key={ch.id} ch={ch} />
            ))}
          </div>
          {!channels.loading && !channels.items.length && <div class="empty">No subscriptions yet</div>}
          {channels.more && <div ref={channels.sentinel} class="sentinel" />}
        </>
      )}
    </div>
  );
}

// --- History ---------------------------------------------------------------------------

export function HistoryPage() {
  const signedIn = getAccount().signedIn;
  const [gen, setGen] = useState(0);
  const local = () =>
    historyList().map((e) => ({ id: e.id, title: e.title, channel: e.channel, channelId: e.channelId, duration: e.duration, live: e.live }));
  const paged = usePaged(
    signedIn ? pagedTokens((c) => api.accountFeed('history', c)) : () => Promise.resolve({ items: local(), more: false }),
    'history' + signedIn + gen,
  );
  return (
    <div class="page">
      <div class="page-head">
        <h1 class="page-title">History {signedIn && <small class="muted">from your YouTube account</small>}</h1>
        {!signedIn && (
          <button
            class="btn"
            onClick={async () => {
              await clearHistory();
              toast('History cleared');
              setGen(gen + 1);
            }}
          >
            Clear history
          </button>
        )}
      </div>
      <VideoGrid items={paged.items} paged={paged} empty="Nothing watched yet" />
    </div>
  );
}
