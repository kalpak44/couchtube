import qrcode from 'qrcode-generator';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../../web/src/api.js';
import { getAccount, historyEntry, refreshAccount } from '../../web/src/state.js';
import { showArt, videoArt } from '../../web/src/art.js';
import { fmtDuration, metaLine } from '../../web/src/util.js';
import { setQueue, toast } from './lib.js';

const PATHS = {
  home: 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z',
  search:
    'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  subs: 'M20 8H4V6h16v2zm-2-6H6v2h12V2zm4 10v8c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2v-8c0-1.1.9-2 2-2h16c1.1 0 2 .9 2 2zm-6 4l-6-3.27v6.53L16 16z',
  history:
    'M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
  settings:
    'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
  person:
    'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
  play: 'M8 5v14l11-7z',
  tv: 'M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h5v2h8v-2h5c1.1 0 1.99-.9 1.99-2L23 5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z',
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  library: 'M4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6zm16-4H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-2 5h-3v5.5a2.5 2.5 0 1 1-2.5-2.5c.57 0 1.08.19 1.5.51V5h4v2z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
};

export function Icon({ name, size }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" width={size || 24} height={size || 24} aria-hidden="true">
      <path d={PATHS[name]} fill="currentColor" />
    </svg>
  );
}

export function Avatar({ src, name, size }) {
  return (
    <span class="avatar" style={{ width: size, height: size }}>
      {src ? <img src={src} alt="" loading="lazy" /> : (name || '?').charAt(0).toUpperCase()}
    </span>
  );
}

// Artwork shows an image at the resolution of the box it fills.
export function Artwork({ src }) {
  const ref = useRef(null);
  useEffect(() => {
    const img = ref.current;
    return showArt(img, src, () => img.clientWidth * (window.devicePixelRatio || 1));
  }, [src]);
  return <img ref={ref} alt="" loading="lazy" />;
}

export function VideoCard({ item, list, index, hideChannel }) {
  const hist = historyEntry(item.id);
  const progress = item.watched || (hist && hist.duration ? Math.min(1, hist.position / hist.duration) : 0);
  return (
    <a class="card" href={'#/watch/' + item.id} onClick={() => list && setQueue(list, index)}>
      <div class="card-thumb">
        <Artwork src={videoArt(item.id)} />
        {item.live ? <span class="badge live">LIVE</span> : item.duration ? <span class="badge">{fmtDuration(item.duration)}</span> : null}
        {progress > 0.02 && (
          <div class="card-progress">
            <div style={{ width: progress * 100 + '%' }} />
          </div>
        )}
      </div>
      <div class="card-title">{item.title}</div>
      <div class="card-meta">
        {!hideChannel && item.channel && (
          <span
            class="card-channel"
            onClick={(e) => {
              if (!item.channelId) return;
              e.preventDefault();
              location.hash = '#/channel/' + item.channelId;
            }}
          >
            {item.channel}
          </span>
        )}
        <span>{metaLine(item)}</span>
      </div>
    </a>
  );
}

export function VideoGrid({ items, hideChannel, paged, empty }) {
  if (paged && paged.loading && !items.length) return <Skeletons />;
  if (paged && paged.error && !items.length) return <div class="empty">{paged.error}</div>;
  if (!items.length) return <div class="empty">{empty || 'Nothing here yet'}</div>;
  return (
    <>
      <div class="grid">
        {items.map((it, i) => (
          <VideoCard key={it.id} item={it} list={items} index={i} hideChannel={hideChannel} />
        ))}
      </div>
      {paged && paged.more && <div ref={paged.sentinel} class="sentinel" />}
    </>
  );
}

export function Skeletons({ n, row }) {
  return (
    <div class={row ? 'row-scroll' : 'grid'}>
      {Array.from({ length: n || 8 }).map((_, i) => (
        <div key={i} class="card skeleton">
          <div class="card-thumb" />
          <div class="card-title" />
        </div>
      ))}
    </div>
  );
}

export function ChannelTile({ ch }) {
  return (
    <a class="channel-tile" href={'#/channel/' + ch.id}>
      <Avatar src={ch.avatar} name={ch.name} />
      <span>{ch.name}</span>
    </a>
  );
}

// SignIn shows Google's device code as a QR, a link and the code itself, and
// waits for the approval.
export function SignIn({ onClose }) {
  const [p, setP] = useState(null);
  const [note, setNote] = useState('Waiting for approval…');
  useEffect(() => {
    let timer = null;
    let alive = true;
    api
      .signIn()
      .then((pending) => {
        if (!alive) return;
        setP(pending);
        timer = setInterval(async () => {
          const a = await refreshAccount().catch(() => null);
          if (!a) return;
          if (a.signedIn) {
            clearInterval(timer);
            toast('Signed in' + (a.name ? ' as ' + a.name : ''));
            window.dispatchEvent(new CustomEvent('ct:account'));
            onClose();
          } else if (a.pending && a.pending.error) setNote(a.pending.error);
          else if (!a.pending) setNote('The code expired. Close and try again.');
        }, 3000);
      })
      .catch((e) => setNote(e.message));
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const link = p ? p.url + '?user_code=' + encodeURIComponent(p.userCode) : '';
  let svg = '';
  if (p) {
    const q = qrcode(0, 'M');
    q.addData(link);
    q.make();
    svg = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  }
  return (
    <div class="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal signin">
        <button class="icon-btn modal-close" onClick={onClose} aria-label="Close">
          <Icon name="close" />
        </button>
        <h2>Sign in to YouTube</h2>
        <div class="signin-body">
          <div class="signin-qr" dangerouslySetInnerHTML={{ __html: svg }} />
          <div class="signin-type">
            <p>Scan with your phone, or</p>
            {p && (
              <a class="btn primary" href={link} target="_blank" rel="noopener">
                Open the sign-in page
              </a>
            )}
            <p>and enter</p>
            <div class="signin-code">{p ? p.userCode : '…'}</div>
          </div>
        </div>
        <p class="signin-note">{note}</p>
      </div>
    </div>
  );
}

export function signedIn() {
  return getAccount().signedIn;
}
