import { h } from './dom.js';

// Artwork at the size it is shown. An image starts as its small copy, so rows
// fill at once, and is swapped for a sharp one when it comes on screen.

const VIDEO = /^https:\/\/i\.ytimg\.com\/vi\/([\w-]{11})\//;
const SQUARE = /=w\d+-h\d+[^/]*$/;
const SIDED = /=s\d+[^/]*$/;
const WIDTHS = [120, 226, 544, 1080];
// YouTube answers a missing thumbnail with a 120px grey image, not an error.
const PLACEHOLDER = 120;

const found = {};

// pixels is how many device pixels a length in rem covers.
export function pixels(rem) {
  return ((rem * window.innerWidth) / 120) * (window.devicePixelRatio || 1);
}

function resize(src, n) {
  if (SQUARE.test(src)) return src.replace(SQUARE, '=w' + n + '-h' + n + '-l90-rj');
  return src.replace(SIDED, '=s' + n);
}

export function videoArt(id) {
  return 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg';
}

export function smallArt(src) {
  const m = VIDEO.exec(src);
  return m ? videoArt(m[1]) : resize(src, 226);
}

// candidates lists the sharp copies to try for a size, best first.
function candidates(src, px) {
  const m = VIDEO.exec(src);
  if (m) {
    if (px <= 180) return [];
    const names = px > 720 ? ['maxresdefault', 'hq720', 'sddefault'] : ['hq720', 'sddefault'];
    return names.map((n) => 'https://i.ytimg.com/vi/' + m[1] + '/' + n + '.jpg');
  }
  if (!SQUARE.test(src) && !SIDED.test(src)) return [];
  const n = WIDTHS.filter((w) => w >= px)[0] || WIDTHS[WIDTHS.length - 1];
  return n > 226 ? [resize(src, n)] : [];
}

// sharpArt finds the best copy that exists for a box of px device pixels and
// hands it to done once loaded.
export function sharpArt(src, px, done) {
  const urls = candidates(src, px);
  const key = urls[0];
  if (!key) return;
  const attempt = (i) => {
    const url = found[key] || urls[i];
    if (!url) return;
    const probe = new Image();
    probe.onload = () => {
      if (VIDEO.test(url) && probe.naturalWidth <= PLACEHOLDER) return attempt(i + 1);
      found[key] = url;
      done(url);
    };
    probe.onerror = () => {
      if (!found[key]) attempt(i + 1);
    };
    probe.src = url;
  };
  attempt(0);
}

// Tiles scrolled past quickly are left at their small copy.
const observer =
  'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          const img = e.target;
          clearTimeout(img.__wait);
          if (!e.isIntersecting) return;
          img.__wait = setTimeout(() => {
            observer.unobserve(img);
            img.__sharpen();
          }, 120);
        });
      })
    : null;

// showArt puts src into an image, small at first and sharp once on screen;
// width gives the box's device pixels then. It returns a function that stops it.
export function showArt(img, src, width) {
  let on = true;
  img.classList.remove('letterboxed', 'broken');
  img.onerror = () => {
    img.onerror = () => img.classList.add('broken');
    img.src = src;
  };
  img.src = smallArt(src);
  img.__sharpen = () =>
    sharpArt(src, width(), (url) => {
      if (!on) return;
      img.src = url;
      // Only this size has black bars baked in; square boxes zoom past them.
      img.classList.toggle('letterboxed', url.indexOf('/sddefault') > 0);
    });
  if (observer) observer.observe(img);
  else img.__sharpen();
  return () => {
    on = false;
    clearTimeout(img.__wait);
    if (observer) observer.unobserve(img);
  };
}

// artImg is an image of src for a box whose longer side is rem wide.
export function artImg(src, rem, cls) {
  const img = h('img', { alt: '', class: cls || null });
  showArt(img, src, () => pixels(rem));
  return img;
}

// ambient fills its parent with a soft wash of an artwork's colours. The small
// copy is blurred at an eighth of the size and scaled up, which a TV can afford.
export function ambient() {
  const el = h('div', { class: 'ambient' });
  let shown = '';
  return {
    el,
    set(src) {
      const url = src ? smallArt(src) : '';
      if (url === shown) return;
      shown = url;
      const old = Array.prototype.slice.call(el.children);
      const drop = () => {
        old.forEach((o) => o.classList.remove('shown'));
        setTimeout(() => old.forEach((o) => o.remove()), 700);
      };
      if (!url) return drop();
      const layer = h('div', { class: 'ambient-art', style: { backgroundImage: 'url("' + url + '")' } });
      const probe = new Image();
      probe.onload = () => {
        if (shown !== url) return;
        el.appendChild(layer);
        // Laid out once transparent, so the change of opacity animates.
        void layer.offsetWidth;
        layer.classList.add('shown');
        drop();
      };
      probe.src = url;
    },
  };
}
