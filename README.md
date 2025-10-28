# LAN P2P Meeting (WebRTC Mesh) — JavaScript Only

A simple browser-based meeting app for local networks. Uses WebRTC for audio/video and RTCDataChannel for chat. No cloud services, no STUN/TURN: it only works inside the same LAN.

## Features
- Mesh topology (each peer connects to others) for 2–6 users
- Local-only signaling via WebSocket (ws://) on LAN
- mDNS/Bonjour advertisement for service discovery
- Text chat via RTCDataChannel
- QR code to join (LAN IP + room id)
- Auto-reconnect signaling, peer leave handling

## Project Structure
```
/
├── package.json
├── server.js
└── public
    ├── index.html
    ├── style.css
    ├── client.js
    └── peer-connection.js
```

## Requirements
- Node.js 18+
- Modern browser (Chrome, Edge, Firefox) on the same LAN

## Setup
```
npm install
npm start
```
Then open the app from another device on the same LAN at:
```
http://<LAN-IP>:3000
```
Example: http://192.168.1.20:3000

Tip: Click the “QR” link after creating/joining a room and scan it from another device.

## Usage
1. Enter your display name.
2. Create a room or enter a Room ID and Join.
3. Grant camera/microphone permissions.
4. Share the Room ID or QR with others on the same Wi‑Fi/LAN.

## How It Works
- The Node server serves static files and hosts a WebSocket endpoint at /ws.
- Clients create/join rooms and exchange SDP/ICE over the signaling channel.
- Each browser builds a RTCPeerConnection to every other peer (mesh).
- Only host ICE candidates are forwarded (LAN-only). No STUN/TURN servers are used.

### Why Mesh on LAN?
- Low-latency and private: media stays on your local network.
- Simple and robust for small groups (2–6). On LAN bandwidth, N×(peers−1) upload is typically fine.
- For larger groups or mixed networks, use an SFU (e.g., mediasoup) to scale.

### Security Notes
- WebRTC uses SRTP/DTLS for media security.
- Signaling is ws:// by default. To enable TLS, put a reverse proxy (Nginx/Caddy) in front and serve wss://.
- No external STUN/TURN servers; only host candidates on LAN are exchanged.

## Troubleshooting
- Camera/mic permission denied: allow access in the browser.
- Windows/macOS firewall: allow Node to listen on port 3000, and allow local network access for the browser.
- No peers connect: ensure all devices are on the same subnet/Wi‑Fi and can reach http://<LAN-IP>:3000.
- mDNS not visible: service still works without Bonjour; just use the LAN IP.
- ICE candidates missing: some networks block peer-to-peer. Ensure devices can reach each other directly (no client isolation).

## Development
```
npm run dev
```

## Extending
- Add screenshare: getDisplayMedia and add that track to each RTCPeerConnection.
- Mute/video toggle buttons: enable/disable local tracks.
- Switch to SFU for more than ~6 participants.

## License
MIT

