import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT) || 8080;

/** @type {Map<string, Set<WebSocket & { roomId?: string; peerId?: string; isAlive?: boolean }>>} */
const rooms = new Map();

function normalizeRoomId(raw) {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .slice(0, 32);
}

function sendJson(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function removeFromRoom(socket) {
  const { roomId, peerId } = socket;
  if (!roomId) return;

  const room = rooms.get(roomId);
  if (room) {
    room.delete(socket);
    for (const peer of room) {
      sendJson(peer, { type: 'peer-left', roomId, peerId });
    }
    if (room.size === 0) {
      rooms.delete(roomId);
    }
  }

  socket.roomId = undefined;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    });
    res.end('ok');
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const client = /** @type {WebSocket & { roomId?: string; peerId?: string; isAlive?: boolean }} */ (ws);
  client.isAlive = true;

  client.on('pong', () => {
    client.isAlive = true;
  });

  client.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    const { type } = msg;

    if (type === 'join') {
      const roomId = normalizeRoomId(msg.roomId);
      const peerId = String(msg.peerId ?? '').slice(0, 64);
      if (!roomId || !peerId) return;

      removeFromRoom(client);

      let room = rooms.get(roomId);
      if (!room) {
        room = new Set();
        rooms.set(roomId, room);
      }

      const existingPeers = [];
      for (const peer of room) {
        if (peer.peerId) {
          existingPeers.push(peer.peerId);
        }
      }

      client.roomId = roomId;
      client.peerId = peerId;
      room.add(client);

      sendJson(client, { type: 'joined', roomId, peers: existingPeers });

      for (const peer of room) {
        if (peer !== client) {
          sendJson(peer, { type: 'peer-joined', roomId, peerId });
        }
      }
      return;
    }

    if (type === 'leave') {
      removeFromRoom(client);
      return;
    }

    if (
      type === 'offer' ||
      type === 'answer' ||
      type === 'ice-candidate' ||
      type === 'note-relay'
    ) {
      const roomId = client.roomId || normalizeRoomId(msg.roomId);
      if (!roomId) return;

      const room = rooms.get(roomId);
      if (!room || !room.has(client)) return;

      const targetId = typeof msg.targetId === 'string' ? msg.targetId : undefined;
      const relayPayload = {
        ...msg,
        roomId,
        peerId: client.peerId,
      };

      for (const peer of room) {
        if (peer === client) continue;
        if (targetId && peer.peerId !== targetId) continue;
        sendJson(peer, relayPayload);
      }
    }
  });

  client.on('close', () => {
    removeFromRoom(client);
  });

  client.on('error', () => {
    removeFromRoom(client);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    const client = /** @type {WebSocket & { isAlive?: boolean }} */ (ws);
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
  }
}, 30_000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

server.listen(PORT, () => {
  console.log(`poyo signaling server listening on :${PORT}`);
});
