import { useEffect, useRef, useState } from 'preact/hooks';

// --- Routing: #/path?query, the same links the TV app understands ----------------------

function parse() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  const params = {};
  new URLSearchParams(qs || '').forEach((v, k) => (params[k] = v));
  const parts = path.split('/').filter(Boolean);
  return { path, parts, params };
}

export function useRoute() {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => {
      setRoute(parse());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

// swap goes to a page in place of this one, so Back skips it.
export function swap(to) {
  location.replace('#' + to);
}

export function navigate(to) {
  location.hash = to;
}

// The mode, YouTube or Music, that this browser last used.
const MODE_KEY = 'ct.mode';

export function savedMode() {
  try {
    return localStorage.getItem(MODE_KEY) === 'music' ? 'music' : 'video';
  } catch (e) {
    return 'video';
  }
}

export function saveMode(mode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch (e) {
    // Private windows may refuse; the page itself still tells the mode.
  }
}

// --- Up next: the list a video was opened from --------------------------------------------

let queue = { items: [], index: -1 };

export function setQueue(items, index) {
  queue = { items: items.slice(), index };
}

export function queueFor(id) {
  if (queue.items[queue.index] && queue.items[queue.index].id === id) return queue;
  const i = queue.items.findIndex((it) => it.id === id);
  return i >= 0 ? { items: queue.items, index: i } : { items: [], index: -1 };
}

// --- Paged lists ---------------------------------------------------------------------------

// pagedTokens turns YouTube's continuation tokens into the page numbers usePaged asks for.
export function pagedTokens(fetchPage) {
  const tokens = [''];
  return (page) =>
    fetchPage(tokens[page] || '').then((res) => {
      tokens[page + 1] = res.next;
      return { items: res.items || res.channels || [], more: !!res.next };
    });
}

// usePaged loads page 0 when key changes, and the next page whenever the
// returned sentinel scrolls into view.
export function usePaged(loader, key) {
  const [state, setState] = useState({ items: [], more: false, loading: true, error: '' });
  const page = useRef(0);
  const busy = useRef(false);
  const gen = useRef(0);
  const sentinel = useRef(null);

  const load = async (reset) => {
    if (busy.current && !reset) return;
    const mine = reset ? ++gen.current : gen.current;
    if (reset) page.current = 0;
    busy.current = true;
    try {
      const res = await loader(page.current);
      if (mine !== gen.current) return;
      page.current++;
      setState((s) => ({ items: reset ? res.items : s.items.concat(res.items), more: !!res.more, loading: false, error: '' }));
    } catch (e) {
      if (mine === gen.current) setState((s) => ({ ...s, loading: false, error: e.message }));
    } finally {
      if (mine === gen.current) busy.current = false;
    }
  };

  useEffect(() => {
    setState({ items: [], more: false, loading: true, error: '' });
    load(true);
  }, [key]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !state.more) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) load(false);
    }, { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [state.more, state.items.length]);

  return { ...state, sentinel };
}

export function useAsync(fn, deps) {
  const [state, setState] = useState({ data: null, error: '', loading: true });
  useEffect(() => {
    let alive = true;
    setState({ data: null, error: '', loading: true });
    fn()
      .then((data) => alive && setState({ data, error: '', loading: false }))
      .catch((e) => alive && setState({ data: null, error: e.message, loading: false }));
    return () => {
      alive = false;
    };
  }, deps);
  return state;
}

// --- Toasts --------------------------------------------------------------------------------

let toastHost = null;

export function toast(message, kind) {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toasts';
    document.body.appendChild(toastHost);
  }
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = message;
  toastHost.appendChild(el);
  setTimeout(() => el.classList.add('out'), 2800);
  setTimeout(() => el.remove(), 3200);
}

// A re-render after a shared-state change outside Preact, such as a sign-in.
export function useEvent(name) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener(name, on);
    return () => window.removeEventListener(name, on);
  }, [name]);
}
