import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT) || 8080;
const MAX_PAYLOAD_BYTES = 256 * 1024; // 256 KB
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 80;
const ROOM_BUFFER_MAX = 25;
const ROOM_BUFFER_TTL_MS = 10 * 60 * 1000; // 10 min after room empties

const startedAt = Date.now();
let totalMessagesRelayed = 0;

/** @type {Map<string, Set<WebSocket & { roomId?: string; peerId?: string; isAlive?: boolean; rateTimestamps?: number[] }>>} */
const rooms = new Map();

/**
 * Ephemeral in-memory ring buffer holding ONLY encrypted note-relay payloads
 * so peers joining a few seconds late still receive recent encrypted room notes.
 * Auto-purged 10 minutes after the room empties. Zero disk storage.
 * @type {Map<string, { entries: Array<{ msgId?: string; payload: object }>; expiresAt: number }>}
 */
const roomBuffers = new Map();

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

function checkRateLimit(client) {
  const now = Date.now();
  if (!client.rateTimestamps) {
    client.rateTimestamps = [];
  }
  const cutoff = now - RATE_WINDOW_MS;
  while (client.rateTimestamps.length > 0 && client.rateTimestamps[0] < cutoff) {
    client.rateTimestamps.shift();
  }
  if (client.rateTimestamps.length >= RATE_MAX_MESSAGES) {
    return false;
  }
  client.rateTimestamps.push(now);
  return true;
}

function appendRoomBuffer(roomId, payload) {
  let bucket = roomBuffers.get(roomId);
  if (!bucket) {
    bucket = { entries: [], expiresAt: Date.now() + ROOM_BUFFER_TTL_MS };
    roomBuffers.set(roomId, bucket);
  }
  if (payload.msgId && bucket.entries.some((e) => e.msgId === payload.msgId)) {
    return;
  }
  bucket.entries.push({ msgId: payload.msgId, payload });
  if (bucket.entries.length > ROOM_BUFFER_MAX) {
    bucket.entries.shift();
  }
  bucket.expiresAt = Date.now() + ROOM_BUFFER_TTL_MS;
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
      const bucket = roomBuffers.get(roomId);
      if (bucket) {
        bucket.expiresAt = Date.now() + ROOM_BUFFER_TTL_MS;
      }
    }
  }

  socket.roomId = undefined;
}

function countActivePeers() {
  let total = 0;
  for (const set of rooms.values()) {
    total += set.size;
  }
  return total;
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && urlPath === '/health') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    });
    res.end('ok');
    return;
  }

  if (req.method === 'GET' && urlPath === '/stats') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        status: 'ok',
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        activeRooms: rooms.size,
        activePeers: countActivePeers(),
        bufferedRooms: roomBuffers.size,
        totalMessagesRelayed,
      })
    );
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD_BYTES });

wss.on('connection', (ws) => {
  const client = /** @type {WebSocket & { roomId?: string; peerId?: string; isAlive?: boolean; rateTimestamps?: number[] }} */ (ws);
  client.isAlive = true;

  client.on('pong', () => {
    client.isAlive = true;
  });

  client.on('message', (raw) => {
    if (!checkRateLimit(client)) {
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    const { type } = msg;

    if (type === 'ping') {
      sendJson(client, { type: 'pong', ts: Date.now() });
      return;
    }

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

      // Replay ephemeral encrypted note-relay packets for late-joining peers
      const bucket = roomBuffers.get(roomId);
      if (bucket && bucket.entries.length > 0) {
        for (const entry of bucket.entries) {
          if (entry.payload.peerId !== peerId) {
            sendJson(client, entry.payload);
          }
        }
      }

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
      type === 'note-relay' ||
      type === 'file-relay-meta' ||
      type === 'file-relay-chunk'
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

      if (type === 'note-relay') {
        appendRoomBuffer(roomId, relayPayload);
      }

      for (const peer of room) {
        if (peer === client) continue;
        if (targetId && peer.peerId !== targetId) continue;
        sendJson(peer, relayPayload);
        totalMessagesRelayed += 1;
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
  const now = Date.now();

  for (const ws of wss.clients) {
    const client = /** @type {WebSocket & { isAlive?: boolean }} */ (ws);
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
  }

  for (const [roomId, bucket] of roomBuffers.entries()) {
    if (!rooms.has(roomId) && now >= bucket.expiresAt) {
      roomBuffers.delete(roomId);
    }
  }
}, 30_000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

function gracefulShutdown(signal) {
  console.log(`poyo signaling received ${signal}, shutting down…`);
  clearInterval(heartbeat);
  for (const ws of wss.clients) {
    try {
      ws.close(1001, 'server restarting');
    } catch {
      // Ignore close errors
    }
  }
  wss.close(() => {
    server.close(() => {
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(PORT, () => {
  console.log(`poyo signaling server listening on :${PORT}`);
});
