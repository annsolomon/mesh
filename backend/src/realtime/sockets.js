// WebSocket fan-out for the console and app. Auth via ?token=<access JWT>.
import { WebSocketServer } from 'ws';
import { bus } from './bus.js';
import { verifyAccess } from '../auth/tokens.js';

export function attachSockets(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://x');
    const user = verifyAccess(url.searchParams.get('token'));
    if (!user) { ws.close(4401, 'unauthorized'); return; }
    ws.user = user;
    ws.send(JSON.stringify({ event: 'hello', data: { role: user.role } }));
  });
  const onEvent = (evt) => {
    for (const ws of wss.clients) {
      if (ws.readyState !== 1 || !ws.user) continue;
      const { audience } = evt.live ?? {};
      const allowed =
        audience === 'public' ||
        ws.user.role === 'ADMIN' ||
        (audience === `entity:${ws.user.entityId}` && ws.user.entityId) ||
        audience === `user:${ws.user.sub}`;
      if (allowed) ws.send(JSON.stringify({ event: evt.event, data: evt.data, at: evt.at }));
    }
  };
  bus.on('event', onEvent);
  const ping = setInterval(() => wss.clients.forEach((c) => c.readyState === 1 && c.ping()), 30000);
  return () => { clearInterval(ping); bus.off('event', onEvent); wss.close(); };
}
