export function fmtDuration(total) {
  const s = Math.max(0, Math.floor(total || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => (n < 10 ? '0' : '') + n;
  return h ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
}

export function fmtCount(n) {
  if (!n) return '';
  const units = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];
  for (const [size, suffix] of units) {
    if (n >= size) {
      const v = n / size;
      return (v >= 10 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')) + suffix;
    }
  }
  return String(n);
}

export function fmtViews(n) {
  return n ? fmtCount(n) + ' views' : '';
}

export function fmtAge(ts) {
  if (!ts) return '';
  const diff = Date.now() / 1000 - ts;
  const units = [
    [31536000, 'year'],
    [2592000, 'month'],
    [604800, 'week'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, name] of units) {
    if (diff >= size) {
      const v = Math.floor(diff / size);
      return v + ' ' + name + (v > 1 ? 's' : '') + ' ago';
    }
  }
  return 'just now';
}

// hqdefault is 4:3 with the letterbox baked in; object-fit: cover crops it to 16:9.
export function thumb(id) {
  return 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg';
}

export function backdrop(id) {
  return 'https://i.ytimg.com/vi/' + id + '/maxresdefault.jpg';
}

export function debounce(fn, ms) {
  let t = null;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), ms);
  };
}

export function metaLine(item) {
  return [fmtViews(item.views), fmtAge(item.published)].filter(Boolean).join(' • ');
}
