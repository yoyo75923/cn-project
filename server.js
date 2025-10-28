// Node.js signaling server for LAN-only WebRTC mesh conferencing
// - Serves static files from /public
// - WebSocket signaling for rooms (create/join, SDP, ICE)
// - mDNS (Bonjour) advertisement so peers can discover the service on LAN
// - QR endpoint to encode LAN URL + optional room id for quick joining

const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const bonjour = require('bonjour')();
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);

// In-memory room state: roomId -> Set of client objects
// Each client: { id, ws, name, roomId }
/** @type {Map<string, Set<any>>} */
const rooms = new Map();

function getLanIp(request) {
  // Trust host header for QR (works on LAN). For stricter scenarios, resolve local interfaces.
  const hostHeader = request.headers.host || `localhost:${PORT}`;
  return hostHeader;
}

// QR endpoint: /qr?room=ROOMID
app.get('/qr', async (req, res) => {
  try {
    const room = (req.query.room || '').toString();
    const host = getLanIp(req);
    const joinUrl = room
      ? `http://${host}/?room=${encodeURIComponent(room)}`
      : `http://${host}/`;
    const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, scale: 6 });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.send(svg);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// Simple health
app.get('/health', (_req, res) => res.json({ ok: true }));

const wss = new WebSocketServer({ server, path: '/ws' });

// Broadcast helper inside a room
function broadcastToRoom(roomId, data, exceptClientId) {
  const clients = rooms.get(roomId);
  if (!clients) return;
  for (const client of clients) {
    if (client.id === exceptClientId) continue;
    if (client.ws.readyState === 1) {
      client.ws.send(JSON.stringify(data));
    }
  }
}

// Generate a simple unique id
function generateId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36).slice(2);
}

wss.on('connection', (ws) => {
  const client = { id: generateId(), ws, name: '', roomId: '' };

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }

    const type = msg.type;
    if (type === 'create-room') {
      const roomId = msg.roomId || generateId().slice(0, 6);
      client.roomId = roomId;
      client.name = msg.name || '';
      if (!rooms.has(roomId)) rooms.set(roomId, new Set());
      rooms.get(roomId).add(client);

      // reply with current peers (none initially)
      ws.send(JSON.stringify({ type: 'room-created', roomId }));
    }

    if (type === 'join-room') {
      const roomId = msg.roomId;
      client.roomId = roomId;
      client.name = msg.name || '';
      if (!rooms.has(roomId)) rooms.set(roomId, new Set());
      rooms.get(roomId).add(client);

      // notify existing peers a new peer joined
      broadcastToRoom(roomId, { type: 'peer-joined', peerId: client.id, name: client.name }, client.id);

      // reply with list of current peers to caller
      const others = Array.from(rooms.get(roomId)).filter(c => c.id !== client.id).map(c => ({ id: c.id, name: c.name }));
      ws.send(JSON.stringify({ type: 'room-joined', roomId, peers: others }));
    }

    // Signaling relay: offer, answer, ice
    if (type === 'signal') {
      const { targetId, payload } = msg;
      if (!client.roomId) return;
      const peers = rooms.get(client.roomId);
      if (!peers) return;
      for (const p of peers) {
        if (p.id === targetId && p.ws.readyState === 1) {
          p.ws.send(JSON.stringify({ type: 'signal', fromId: client.id, payload }));
        }
      }
    }

    if (type === 'leave-room') {
      const { roomId } = client;
      if (roomId && rooms.has(roomId)) {
        rooms.get(roomId).delete(client);
        broadcastToRoom(roomId, { type: 'peer-left', peerId: client.id }, client.id);
        if (rooms.get(roomId).size === 0) rooms.delete(roomId);
        client.roomId = '';
      }
      ws.send(JSON.stringify({ type: 'left' }));
    }

    // Optional chat fallback through signaling (ensures everyone sees messages even if DC not yet open)
    if (type === 'chat') {
      const { id, name, text } = msg;
      if (!client.roomId) return;
      broadcastToRoom(client.roomId, { type: 'chat', id, name, text }, client.id);
    }
  });

  ws.on('close', () => {
    const { roomId } = client;
    if (roomId && rooms.has(roomId)) {
      rooms.get(roomId).delete(client);
      broadcastToRoom(roomId, { type: 'peer-left', peerId: client.id }, client.id);
      if (rooms.get(roomId).size === 0) rooms.delete(roomId);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

// Advertise service on mDNS for LAN discovery
const service = bonjour.publish({
  name: 'LAN P2P Meeting',
  type: 'http',
  port: Number(PORT),
  txt: { path: '/' }
});

// Graceful shutdown
function shutdown() {
  try { service.stop(); } catch (_) {}
  try { bonjour.destroy(); } catch (_) {}
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);


