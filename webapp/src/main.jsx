import { render } from 'preact';
import { loadState } from '../../web/src/state.js';
import { App } from './app.jsx';
import { savedMode, swap } from './lib.js';

// Opened without a page, the app starts in the mode used last.
if (!location.hash && savedMode() === 'music') swap('/music');

loadState().then(() => render(<App />, document.getElementById('root')));
