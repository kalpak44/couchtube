const enc = encodeURIComponent;

async function req(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.error) || 'Request failed (' + res.status + ')');
  return data;
}

export const api = {
  search: (q, page = 0, record = false, lang = '') =>
    req('GET', '/api/search?q=' + enc(q) + '&page=' + page + (record ? '&record=1' : '') + (lang ? '&lang=' + lang : '')),
  suggest: (q) => req('GET', '/api/suggest?q=' + enc(q)),
  channel: (id, tab = 'videos', page = 0) =>
    req('GET', '/api/channel/' + enc(id) + '?tab=' + tab + '&page=' + page),
  video: (id, refresh) => req('GET', '/api/video/' + id + (refresh ? '?refresh=1' : '')),
  variants: (id) => req('GET', '/api/hls/' + id + '/variants'),
  languages: (id, audio) => req('GET', '/api/hls/' + id + '/languages?audio=' + enc(audio || '')),
  sponsor: (id) => req('GET', '/api/sponsorblock/' + id),
  feed: () => req('GET', '/api/feed'),
  accountFeed: (feed, c) => req('GET', '/api/account/feed/' + feed + (c ? '?c=' + enc(c) : '')),
  accountChannels: (c) => req('GET', '/api/account/channels' + (c ? '?c=' + enc(c) : '')),
  watch: (report) => req('POST', '/api/account/watch', report),
  accountSubscribed: () => req('GET', '/api/account/subscribed'),
  accountSubscribe: (id, on) => req('POST', '/api/account/subscribe', { id, on }),
  subs: () => req('GET', '/api/subscriptions'),
  subscribe: (sub) => req('POST', '/api/subscriptions', sub),
  unsubscribe: (id) => req('DELETE', '/api/subscriptions/' + enc(id)),
  history: () => req('GET', '/api/history'),
  progress: (entry) => req('POST', '/api/history', entry),
  forget: (id) => req('DELETE', '/api/history' + (id ? '/' + id : '')),
  searches: () => req('GET', '/api/searches'),
  settings: () => req('GET', '/api/settings'),
  saveSettings: (patch) => req('PUT', '/api/settings', patch),
  account: () => req('GET', '/api/account'),
  signIn: () => req('POST', '/api/account/signin'),
  signOut: () => req('DELETE', '/api/account'),
  setCookies: async (text) => {
    const res = await fetch('/api/account/cookies', { method: 'PUT', body: text });
    if (!res.ok) throw new Error(((await res.json().catch(() => null)) || {}).error || 'Upload failed');
  },
  clearCookies: () => req('DELETE', '/api/account/cookies'),
  castCode: () => req('GET', '/api/cast/code'),
};
