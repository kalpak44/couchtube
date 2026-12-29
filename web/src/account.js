import qrcode from 'qrcode-generator';
import { api } from './api.js';
import { h } from './dom.js';
import { focus, popLayer, pushLayer } from './nav.js';
import { getAccount, refreshAccount } from './state.js';
import { button, openMenu, toast } from './ui.js';

// openAccount signs in when signed out, and offers sign-out when signed in;
// the sidebar's account item and Settings both open it.
export function openAccount(changed) {
  const notify = () => {
    window.dispatchEvent(new CustomEvent('ct:account'));
    if (changed) changed();
  };
  if (!getAccount().signedIn) return signInDialog(notify);
  const a = getAccount();
  openMenu({
    title: a.name || 'YouTube account',
    subtitle: a.handle || '',
    options: [{ value: 'out', label: 'Sign out', sub: 'Home, subscriptions and history go back to this server’s own' }],
    onSelect: async () => {
      await api.signOut().catch(() => {});
      await refreshAccount().catch(() => {});
      toast('Signed out');
      notify();
    },
  });
}

// signInDialog shows the code to approve on a phone and waits for it.
function signInDialog(done) {
  const code = h('div', { class: 'signin-code' }, '…');
  const where = h('div', { class: 'signin-url' }, 'google.com/device');
  const note = h('div', { class: 'signin-note' }, 'Waiting for approval…');
  const cancel = button('Cancel', null, () => close());
  const qr = h('div', { class: 'signin-qr' });
  const el = h(
    'div',
    { class: 'menu-backdrop signin' },
    h(
      'div',
      { class: 'signin-panel' },
      h('h2', null, 'Sign in to YouTube'),
      h(
        'div',
        { class: 'signin-body' },
        h('div', { class: 'signin-scan' }, qr, h('p', null, 'Scan with your phone')),
        h(
          'div',
          { class: 'signin-type' },
          h('p', null, 'Or go to'),
          where,
          h('p', null, 'and enter this code:'),
          code,
        ),
      ),
      note,
      cancel,
    ),
  );
  document.body.appendChild(el);
  const layer = { el, onBack: () => (close(), true) };
  pushLayer(layer);
  focus(cancel);
  let timer = null;
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    popLayer(layer);
    el.remove();
  }

  api
    .signIn()
    .then((p) => {
      code.textContent = p.userCode;
      where.textContent = p.url.replace(/^https?:\/\/(www\.)?/, '');
      // Google carries user_code through to its sign-in page, so the scan
      // arrives with the code filled in and the phone only has to approve.
      const q = qrcode(0, 'M');
      q.addData(p.url + (p.url.indexOf('?') < 0 ? '?' : '&') + 'user_code=' + encodeURIComponent(p.userCode));
      q.make();
      qr.innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
      timer = setInterval(async () => {
        const a = await refreshAccount().catch(() => null);
        if (!a) return;
        if (a.signedIn) {
          close();
          toast('Signed in' + (a.name ? ' as ' + a.name : ''));
          done();
        } else if (a.pending && a.pending.error) {
          note.textContent = a.pending.error;
        } else if (!a.pending) {
          note.textContent = 'The code expired. Close and try again.';
        }
      }, 3000);
    })
    .catch((e) => {
      note.textContent = e.message;
    });
}

