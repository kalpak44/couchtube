import { activePlayer, play } from './player.js';
import { toast } from './ui.js';

// Commands from a phone linked with the TV code arrive over this stream; the
// browser reconnects it on its own when the server restarts.
export function startCast() {
  if (!window.EventSource) return;
  const events = new EventSource('/api/cast/events');
  events.onmessage = (e) => {
    let cmd;
    try {
      cmd = JSON.parse(e.data);
    } catch (err) {
      return;
    }
    handle(cmd.type, cmd.params || {});
  };
}

function handle(type, p) {
  const player = activePlayer();
  if (type === 'connected') return toast((p.name || 'A phone') + ' connected');
  if (type === 'disconnected') return toast((p.name || 'A phone') + ' disconnected');
  if (type === 'play') {
    if (!p.videoId) return player && player.tryPlay();
    const start = parseFloat(p.currentTime) || 0;
    if (player && player.item && player.item.id === p.videoId) {
      player.remoteSeek(start);
      player.tryPlay();
    } else {
      play([{ id: p.videoId, title: '' }], 0, { start });
    }
    return;
  }
  if (!player) return;
  if (type === 'pause') player.video.pause();
  else if (type === 'seekTo') player.remoteSeek(parseFloat(p.newTime) || 0);
  else if (type === 'setVolume') player.video.volume = Math.max(0, Math.min(1, (parseFloat(p.volume) || 0) / 100));
  else if (type === 'stopVideo') player.close();
}

export function reportCast(state) {
  fetch('/api/cast/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state),
  }).catch(() => {});
}
