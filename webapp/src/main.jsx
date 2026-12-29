import { render } from 'preact';
import { loadState } from '../../web/src/state.js';
import { App } from './app.jsx';

loadState().then(() => render(<App />, document.getElementById('root')));
