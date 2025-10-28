// WebRTC Peer Manager - mesh topology for small groups on LAN
// - No external STUN/TURN; relies on local host candidates only
// - One RTCPeerConnection per peer
// - DataChannel for text chat

class PeerManager {
  constructor(callbacks) {
    this.callbacks = callbacks || {};
    this.localStream = null;
    this.peers = new Map(); // peerId -> { pc, dc, name }
    this._pendingIceByPeerId = new Map();
  }

  _cb(name, payload) {
    const fn = this.callbacks && this.callbacks[name];
    if (typeof fn === 'function') {
      try { fn(payload); } catch (e) { console.error('callback error', name, e); }
    }
  }

  setLocalStream(stream) {
    this.localStream = stream;
  }

  ensurePeer(peerId, name) {
    if (this.peers.has(peerId)) return this.peers.get(peerId);
    const pc = new RTCPeerConnection({
      iceServers: [], // disable STUN/TURN; LAN only
      iceTransportPolicy: 'all',
    });

    // Only gather host candidates for LAN
    // Modern browsers may still probe; we can filter by candidate type
    pc.addEventListener('icecandidate', (ev) => {
      if (!ev.candidate) return;
      const cand = ev.candidate.candidate || '';
      if (cand.includes(' typ host')) {
        this._onIceCandidate(peerId, ev.candidate);
      }
    });

    pc.addEventListener('track', (ev) => {
      const stream = ev.streams[0];
      this._cb('onRemoteTrack', { peerId, stream, name: this.peers.get(peerId)?.name || name });
    });

    // For remote-created datachannels
    pc.addEventListener('datachannel', (ev) => {
      const dc = ev.channel;
      this._wireDc(peerId, dc);
      this.peers.get(peerId).dc = dc;
    });

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    const state = { pc, dc: null, name: name || '' };
    this.peers.set(peerId, state);
    return state;
  }

  removePeer(peerId) {
    const st = this.peers.get(peerId);
    if (st) {
      try { st.dc && st.dc.close(); } catch {}
      try { st.pc && st.pc.close(); } catch {}
    }
    this.peers.delete(peerId);
    this._cb('onPeerLeft', { peerId });
  }

  removeAllPeers() {
    for (const id of Array.from(this.peers.keys())) this.removePeer(id);
  }

  createOffer(peerId, sendSignal) {
    const st = this.ensurePeer(peerId);
    if (!st.dc) {
      const dc = st.pc.createDataChannel('chat');
      this._wireDc(peerId, dc);
      st.dc = dc;
    }
    st.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true }).then((offer) => {
      return st.pc.setLocalDescription(offer).then(() => offer);
    }).then((offer) => {
      sendSignal(peerId, { type: 'offer', sdp: offer.sdp });
    }).catch(console.error);
  }

  async replaceLocalTracks(newStream) {
    this.localStream = newStream;
    for (const [, st] of this.peers) {
      const senders = st.pc.getSenders();
      const newAudio = newStream.getAudioTracks()[0];
      const newVideo = newStream.getVideoTracks()[0];
      for (const sender of senders) {
        if (sender.track && sender.track.kind === 'audio' && newAudio) {
          await sender.replaceTrack(newAudio);
        }
        if (sender.track && sender.track.kind === 'video' && newVideo) {
          await sender.replaceTrack(newVideo);
        }
      }
    }
  }

  onSignal(fromId, payload, sendSignal) {
    const st = this.ensurePeer(fromId);
    if (payload.type === 'offer') {
      const desc = new RTCSessionDescription({ type: 'offer', sdp: payload.sdp });
      st.pc.setRemoteDescription(desc).then(() => {
        return st.pc.createAnswer();
      }).then((answer) => {
        return st.pc.setLocalDescription(answer).then(() => answer);
      }).then((answer) => {
        sendSignal(fromId, { type: 'answer', sdp: answer.sdp });
      }).catch(console.error);
      return;
    }
    if (payload.type === 'answer') {
      const desc = new RTCSessionDescription({ type: 'answer', sdp: payload.sdp });
      st.pc.setRemoteDescription(desc).catch(console.error);
      return;
    }
    if (payload.type === 'ice') {
      const ice = new RTCIceCandidate(payload.candidate);
      st.pc.addIceCandidate(ice).catch(console.error);
      return;
    }
  }

  _onIceCandidate(peerId, candidate) {
    if (!this._sendSignal) {
      if (!this._pendingIceByPeerId.has(peerId)) this._pendingIceByPeerId.set(peerId, []);
      this._pendingIceByPeerId.get(peerId).push(candidate);
      return;
    }
    this._sendSignal(peerId, { type: 'ice', candidate });
  }

  broadcastChat({ name, text }) {
    for (const [peerId, st] of this.peers) {
      if (st.dc && st.dc.readyState === 'open') {
        st.dc.send(JSON.stringify({ name, text }));
      }
    }
  }

  _wireDc(peerId, dc) {
    dc.addEventListener('open', () => {});
    dc.addEventListener('message', (ev) => {
      let data; try { data = JSON.parse(ev.data); } catch { return; }
      this._cb('onDataMessage', { fromId: peerId, name: data.name, text: data.text });
    });
  }
}

// Hook icecandidate sending into the manager by monkey-patching sendSignal when first used
// We attach a lightweight shim so we can emit ICE as needed from createOffer/onSignal flows.
// The client will pass sendSignal into those calls; we capture it once.
(function bindIceForwarding() {
  const origCreateOffer = PeerManager.prototype.createOffer;
  PeerManager.prototype.createOffer = function(peerId, sendSignal) {
    if (!this._sendSignal) this._sendSignal = sendSignal;
    // flush pending ICE for this peer if any
    const pending = this._pendingIceByPeerId?.get(peerId) || [];
    if (pending.length) {
      for (const c of pending) this._sendSignal(peerId, { type: 'ice', candidate: c });
      this._pendingIceByPeerId.set(peerId, []);
    }
    // attach per-peer listener to forward ICE
    const st = this.ensurePeer(peerId);
    if (!st._iceBound) {
      st.pc.addEventListener('icecandidate', (ev) => {
        if (ev.candidate && this._sendSignal) {
          const cand = ev.candidate.candidate || '';
          if (cand.includes(' typ host')) {
            this._sendSignal(peerId, { type: 'ice', candidate: ev.candidate });
          }
        }
      });
      st._iceBound = true;
    }
    return origCreateOffer.call(this, peerId, sendSignal);
  };

  const origOnSignal = PeerManager.prototype.onSignal;
  PeerManager.prototype.onSignal = function(fromId, payload, sendSignal) {
    if (!this._sendSignal) this._sendSignal = sendSignal;
    // also ensure ice forwarding listener for answerer side
    const st = this.ensurePeer(fromId);
    if (!st._iceBound) {
      st.pc.addEventListener('icecandidate', (ev) => {
        if (ev.candidate && this._sendSignal) {
          const cand = ev.candidate.candidate || '';
          if (cand.includes(' typ host')) {
            this._sendSignal(fromId, { type: 'ice', candidate: ev.candidate });
          }
        }
      });
      st._iceBound = true;
    }
    // flush pending ICE for this peer if any
    const pending = this._pendingIceByPeerId?.get(fromId) || [];
    if (pending.length && this._sendSignal) {
      for (const c of pending) this._sendSignal(fromId, { type: 'ice', candidate: c });
      this._pendingIceByPeerId.set(fromId, []);
    }
    return origOnSignal.call(this, fromId, payload, sendSignal);
  };
})();


