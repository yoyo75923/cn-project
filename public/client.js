// Client UI and signaling logic
// - Connects to ws://<host>/ws
// - Handles create/join/leave room actions
// - Relays signaling to PeerManager

(() => {
  const wsUrl = `ws://${location.host}/ws`;
  let ws;
  let connected = false;
  let currentRoomId = '';
  let displayName = '';

  const displayNameInput = document.getElementById('displayName');
  const roomIdInput = document.getElementById('roomId');
  const createBtn = document.getElementById('createRoomBtn');
  const joinBtn = document.getElementById('joinRoomBtn');
  const leaveBtn = document.getElementById('leaveRoomBtn');
  const qrLink = document.getElementById('qrLink');
  const chatMessages = document.getElementById('chatMessages');
  const chatText = document.getElementById('chatText');
  const sendChatBtn = document.getElementById('sendChatBtn');
  const localVideo = document.getElementById('localVideo');
  const remoteGrid = document.getElementById('remoteGrid');
  const enableMediaBtn = document.getElementById('enableMediaBtn');
  const toggleVideoBtn = document.getElementById('toggleVideoBtn');
  const toggleAudioBtn = document.getElementById('toggleAudioBtn');
  const videoSource = document.getElementById('videoSource');
  const audioSource = document.getElementById('audioSource');

  const peerManager = new PeerManager({
    onRemoteTrack: ({ peerId, stream, name }) => {
      const tile = ensurePeerTile(peerId, name);
      const video = tile.querySelector('video');
      if (video) video.srcObject = stream;
    },
    onPeerLeft: ({ peerId }) => {
      const tile = document.getElementById(`peer-${peerId}`);
      if (tile) tile.remove();
    },
    onDataMessage: ({ fromId, name, text }) => {
      appendMsg(`${name || fromId}`, text, false);
    }
  });

  function ensurePeerTile(peerId, name) {
    let tile = document.getElementById(`peer-${peerId}`);
    if (!tile) {
      tile = document.createElement('div');
      tile.className = 'peer-tile';
      tile.id = `peer-${peerId}`;
      const v = document.createElement('video');
      v.autoplay = true; v.playsInline = true;
      tile.appendChild(v);
      const label = document.createElement('div');
      label.className = 'peer-name';
      label.textContent = name || peerId;
      tile.appendChild(label);
      remoteGrid.appendChild(tile);
    } else {
      const label = tile.querySelector('.peer-name');
      if (label && name) label.textContent = name;
    }
    return tile;
  }

  // Auto fill from URL
  const params = new URLSearchParams(location.search);
  const presetRoom = params.get('room') || '';
  if (presetRoom) roomIdInput.value = presetRoom;

  // Media helpers
  async function listDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const vids = devices.filter(d => d.kind === 'videoinput');
      const auds = devices.filter(d => d.kind === 'audioinput');
      videoSource.innerHTML = '';
      audioSource.innerHTML = '';
      vids.forEach((d, i) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId; opt.textContent = d.label || `Camera ${i+1}`;
        videoSource.appendChild(opt);
      });
      auds.forEach((d, i) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId; opt.textContent = d.label || `Microphone ${i+1}`;
        audioSource.appendChild(opt);
      });
    } catch (e) { console.warn('enumerateDevices failed', e); }
  }

  let localStream;
  async function enableMedia() {
    try {
      const constraints = {
        video: videoSource.value ? { deviceId: { exact: videoSource.value } } : true,
        audio: audioSource.value ? { deviceId: { exact: audioSource.value } } : true,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      localStream = stream;
      localVideo.srcObject = stream;
      peerManager.setLocalStream(stream);
      // Enable toggles
      toggleVideoBtn.disabled = false;
      toggleAudioBtn.disabled = false;
    } catch (err) {
      console.error('getUserMedia failed', err);
      alert('Camera/microphone permission required.');
    }
  }

  function toggleTrack(kind) {
    if (!localStream) return;
    const tracks = kind === 'video' ? localStream.getVideoTracks() : localStream.getAudioTracks();
    if (!tracks.length) return;
    tracks.forEach(t => t.enabled = !t.enabled);
    const enabled = tracks[0].enabled;
    if (kind === 'video') toggleVideoBtn.textContent = enabled ? 'Video On' : 'Video Off';
    if (kind === 'audio') toggleAudioBtn.textContent = enabled ? 'Mic On' : 'Mic Off';
  }

  async function switchDevices() {
    if (!localStream) return enableMedia();
    const constraints = {
      video: videoSource.value ? { deviceId: { exact: videoSource.value } } : true,
      audio: audioSource.value ? { deviceId: { exact: audioSource.value } } : true,
    };
    const newStream = await navigator.mediaDevices.getUserMedia(constraints);
    // Replace tracks in RTCPeerConnections
    await peerManager.replaceLocalTracks(newStream);
    // stop old tracks
    localStream.getTracks().forEach(t => t.stop());
    localStream = newStream;
    localVideo.srcObject = newStream;
  }

  function connectWs() {
    if (connected) return;
    ws = new WebSocket(wsUrl);
    ws.onopen = () => { connected = true; };
    ws.onclose = () => { connected = false; setTimeout(connectWs, 1000); };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'room-created') {
        currentRoomId = msg.roomId;
        updateUiJoined();
        appendMsg('System', `Room created: ${currentRoomId}`, false);
        appendMsg('System', `You joined as ${displayName || 'Anonymous'}`, false);
      }
      if (msg.type === 'room-joined') {
        currentRoomId = msg.roomId;
        updateUiJoined();
        appendMsg('System', `Joined room: ${currentRoomId}`, false);
        appendMsg('System', `You joined as ${displayName || 'Anonymous'}`, false);
        // Polite joiner: do NOT create offers. Wait for existing peers to offer.
        msg.peers.forEach(p => {
          peerManager.ensurePeer(p.id, p.name);
          ensurePeerTile(p.id, p.name);
        });
      }
      if (msg.type === 'peer-joined') {
        // Existing participants receive this and should create an offer toward the new peer
        peerManager.ensurePeer(msg.peerId, msg.name);
        ensurePeerTile(msg.peerId, msg.name);
        appendMsg('System', `${msg.name || msg.peerId} joined`, false);
        peerManager.createOffer(msg.peerId, sendSignal);
      }
      if (msg.type === 'peer-left') {
        peerManager.removePeer(msg.peerId);
        appendMsg('System', `${msg.peerId} left`, false);
      }
      if (msg.type === 'signal') {
        peerManager.onSignal(msg.fromId, msg.payload, sendSignal);
      }
      if (msg.type === 'chat') {
        appendMsg(msg.name || msg.id || 'Peer', msg.text || '', false);
      }
      if (msg.type === 'left') {
        updateUiLeft();
      }
    };
  }
  connectWs();
  // Populate device lists (requires permission in some browsers to see labels)
  listDevices();
  navigator.mediaDevices.addEventListener && navigator.mediaDevices.addEventListener('devicechange', listDevices);

  function sendSignal(targetId, payload) {
    ws?.send(JSON.stringify({ type: 'signal', targetId, payload }));
  }

  function createRoom() {
    displayName = displayNameInput.value.trim() || 'Anonymous';
    const desired = roomIdInput.value.trim();
    ws?.send(JSON.stringify({ type: 'create-room', name: displayName, roomId: desired }));
  }

  function joinRoom() {
    displayName = displayNameInput.value.trim() || 'Anonymous';
    const roomId = roomIdInput.value.trim();
    if (!roomId) return alert('Enter Room ID');
    ws?.send(JSON.stringify({ type: 'join-room', name: displayName, roomId }));
  }

  function leaveRoom() {
    if (!currentRoomId) return;
    ws?.send(JSON.stringify({ type: 'leave-room' }));
    peerManager.removeAllPeers();
  }

  function updateUiJoined() {
    roomIdInput.value = currentRoomId;
    leaveBtn.disabled = false;
    createBtn.disabled = true;
    joinBtn.disabled = true;
    qrLink.href = `/qr?room=${encodeURIComponent(currentRoomId)}`;
  }
  function updateUiLeft() {
    leaveBtn.disabled = true;
    createBtn.disabled = false;
    joinBtn.disabled = false;
    currentRoomId = '';
    qrLink.href = '/qr';
  }

  function appendMsg(author, text, isMe) {
    const div = document.createElement('div');
    div.className = `msg${isMe ? ' me' : ''}`;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${author}`;
    const body = document.createElement('div');
    body.textContent = text;
    div.appendChild(meta);
    div.appendChild(body);
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function sendChat() {
    const text = chatText.value.trim();
    if (!text) return;
    appendMsg('Me', text, true);
    // Broadcast via DataChannel and via signaling fallback so all peers see it
    peerManager.broadcastChat({ name: displayName, text });
    ws?.send(JSON.stringify({ type: 'chat', id: 'self', name: displayName, text }));
    chatText.value = '';
  }

  // Wire UI
  createBtn.addEventListener('click', createRoom);
  joinBtn.addEventListener('click', joinRoom);
  leaveBtn.addEventListener('click', leaveRoom);
  sendChatBtn.addEventListener('click', sendChat);
  chatText.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
  enableMediaBtn.addEventListener('click', enableMedia);
  toggleVideoBtn.addEventListener('click', () => toggleTrack('video'));
  toggleAudioBtn.addEventListener('click', () => toggleTrack('audio'));
  videoSource.addEventListener('change', switchDevices);
  audioSource.addEventListener('change', switchDevices);
})();


