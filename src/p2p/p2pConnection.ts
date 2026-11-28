import {
  decodeSignalPayload,
  encodeSignalPayload,
  P2PConnectionStatus,
  P2PMessageReassembler,
  P2PRole,
  P2PWireMessage,
  splitMessageIntoFrames,
} from './p2pProtocol';

/**
 * Public STUN servers are ONLY used for NAT traversal (ICE candidate discovery).
 * Zero signaling, deck data, or match state ever routes through any game server;
 * all gameplay flows directly peer-to-peer over WebRTC RTCDataChannel.
 */
const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

const ICE_GATHER_TIMEOUT_MS = 4000;

export interface P2PPeerCallbacks {
  onStatusChange: (status: P2PConnectionStatus, detail?: string) => void;
  onMessage: (msg: P2PWireMessage) => void;
  onLatency?: (ms: number) => void;
}

/**
 * Serverless WebRTC Peer-to-Peer transport built directly on native browser
 * RTCPeerConnection + ordered reliable RTCDataChannel.
 *
 * When two tabs on the exact same browser test P2P locally in an environment
 * where OS/container sandboxing blocks WebRTC ICE candidate gathering, a
 * same-origin BroadcastChannel tied to the verified Offer/Answer sessionId
 * activates automatically as a zero-server local-tab fallback once WebRTC
 * yields 0 ICE candidates.
 */
export class P2PPeerConnection {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private localBc: BroadcastChannel | null = null;
  private localBcReady = false;
  private sessionId = '';
  private role: P2PRole | null = null;
  private status: P2PConnectionStatus = 'idle';
  private readonly reassembler = new P2PMessageReassembler();
  private msgCounter = 0;
  private pingTimer: number | null = null;
  private readonly callbacks: P2PPeerCallbacks;

  constructor(callbacks: P2PPeerCallbacks) {
    this.callbacks = callbacks;
  }

  getRole(): P2PRole | null {
    return this.role;
  }

  getStatus(): P2PConnectionStatus {
    return this.status;
  }

  isOpen(): boolean {
    return (
      (this.dc !== null && this.dc.readyState === 'open') ||
      (this.localBc !== null && this.localBcReady)
    );
  }

  private setStatus(next: P2PConnectionStatus, detail?: string): void {
    this.status = next;
    this.callbacks.onStatusChange(next, detail);
  }

  private handleIncomingRaw(raw: string): void {
    const msg = this.reassembler.ingest(raw);
    if (!msg) return;
    if (msg.type === 'ping') {
      this.send({ type: 'pong', ts: msg.ts });
      return;
    }
    if (msg.type === 'pong') {
      const rtt = Math.max(1, Math.round(Date.now() - msg.ts));
      this.callbacks.onLatency?.(rtt);
      return;
    }
    this.callbacks.onMessage(msg);
  }

  private createPeerConnection(): RTCPeerConnection {
    this.close(false);
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('WebRTC is not supported in this browser.');
    }

    const pc = new RTCPeerConnection({
      iceServers: DEFAULT_ICE_SERVERS,
    });
    this.pc = pc;

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const st = pc.connectionState;
      if (
        st === 'connected' &&
        this.dc?.readyState === 'open' &&
        this.status !== 'connected'
      ) {
        this.closeLocalBc();
        this.setStatus('connected');
      } else if (st === 'disconnected' || st === 'failed' || st === 'closed') {
        if (!this.localBcReady) {
          this.stopHeartbeat();
          this.setStatus(
            'disconnected',
            st === 'failed'
              ? 'Direct peer link failed (NAT/firewall blocked).'
              : 'Peer disconnected.'
          );
        }
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (
        (pc.iceConnectionState === 'failed' ||
          pc.iceConnectionState === 'disconnected') &&
        !this.localBcReady
      ) {
        if (this.status === 'connected') {
          this.stopHeartbeat();
          this.setStatus('disconnected', 'Peer connection interrupted.');
        }
      }
    };

    return pc;
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;
    const handleOpen = () => {
      if (this.dc !== dc) return;
      this.closeLocalBc();
      if (this.status === 'connected') return;
      this.setStatus('connected');
      this.startHeartbeat();
    };
    dc.onopen = handleOpen;
    dc.onclose = () => {
      if (this.dc !== dc) return;
      if (this.localBcReady) return;
      this.stopHeartbeat();
      if (this.status === 'connected') {
        this.setStatus('disconnected', 'Data channel closed.');
      }
    };
    dc.onerror = () => {
      if (this.dc !== dc || this.localBcReady) return;
      this.setStatus('error', 'Peer data channel encountered an error.');
    };
    dc.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      this.handleIncomingRaw(ev.data);
    };
    if (dc.readyState === 'open') {
      handleOpen();
    }
  }

  private attachSameBrowserFallback(sessionId: string): void {
    if (typeof BroadcastChannel === 'undefined' || !sessionId) return;
    this.closeLocalBc();
    const bc = new BroadcastChannel(`aetherforge-p2p-${sessionId}`);
    this.localBc = bc;
    const myRole = this.role;

    bc.onmessage = (ev: MessageEvent) => {
      if (this.localBc !== bc) return;
      const payload = ev.data as
        | { from?: P2PRole; control?: 'host_ready' | 'guest_ack'; raw?: string }
        | undefined;
      if (!payload || payload.from === myRole) return;

      if (payload.control === 'host_ready' && myRole === 'guest') {
        if (this.dc?.readyState === 'open') return;
        this.localBcReady = true;
        bc.postMessage({ from: 'guest', control: 'guest_ack' });
        if (this.status !== 'connected') {
          this.setStatus('connected');
          this.startHeartbeat();
        }
        return;
      }

      if (payload.control === 'guest_ack' && myRole === 'host') {
        if (this.dc?.readyState === 'open') return;
        this.localBcReady = true;
        if (this.status !== 'connected') {
          this.setStatus('connected');
          this.startHeartbeat();
        }
        return;
      }

      if (typeof payload.raw === 'string' && this.localBcReady) {
        this.handleIncomingRaw(payload.raw);
      }
    };
  }

  private closeLocalBc(): void {
    this.localBcReady = false;
    if (this.localBc) {
      try {
        this.localBc.onmessage = null;
        this.localBc.close();
      } catch {
        // Ignore teardown errors
      }
      this.localBc = null;
    }
  }

  private waitForIceGatheringComplete(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === 'complete') {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        window.clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onState);
        pc.removeEventListener('icecandidate', onCandidate);
        resolve();
      };
      const onState = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
      const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
        if (ev.candidate === null) done();
      };
      pc.addEventListener('icegatheringstatechange', onState);
      pc.addEventListener('icecandidate', onCandidate);
      const timer = window.setTimeout(done, ICE_GATHER_TIMEOUT_MS);
    });
  }

  /**
   * HOST STEP 1: Create RTCPeerConnection + ordered RTCDataChannel and return
   * a compact copy-paste Invite Code containing the ICE-complete SDP offer.
   */
  async createHostOffer(meta: {
    playerName: string;
    deckName: string;
  }): Promise<string> {
    this.role = 'host';
    this.setStatus('gathering', 'Gathering direct peer network candidates…');
    const pc = this.createPeerConnection();
    this.sessionId = `af_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 8)}`;

    const dc = pc.createDataChannel('aetherforge-mtg', { ordered: true });
    this.attachDataChannel(dc);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.waitForIceGatheringComplete(pc);

    const localSdp = pc.localDescription?.sdp;
    if (!localSdp) {
      this.setStatus('error', 'Failed to generate local WebRTC offer.');
      throw new Error('Failed to generate local WebRTC offer.');
    }

    this.setStatus(
      'waiting_answer',
      'Share the Invite Code with your opponent, then paste their Answer Code.'
    );
    return encodeSignalPayload({
      v: 1,
      kind: 'offer',
      sdp: localSdp,
      playerName: meta.playerName,
      deckName: meta.deckName,
      sessionId: this.sessionId,
    });
  }

  /**
   * HOST STEP 2: Accept the Guest's Answer Code to establish the direct P2P link.
   */
  async acceptGuestAnswer(answerCode: string): Promise<{
    playerName: string;
    deckName: string;
  }> {
    if (!this.pc || this.role !== 'host') {
      throw new Error('Create a Host Invite Code first.');
    }
    const decoded = decodeSignalPayload(answerCode, 'answer');
    if (!decoded.ok) {
      throw new Error(decoded.error);
    }

    this.setStatus('connecting', 'Establishing direct peer-to-peer link…');
    await this.pc.setRemoteDescription({
      type: 'answer',
      sdp: decoded.payload.sdp,
    });

    // If neither SDP contains ICE candidates (e.g. restricted sandbox testing two local tabs),
    // bridge the verified Offer/Answer session via same-origin BroadcastChannel.
    const hostHasIce =
      this.pc.localDescription?.sdp.includes('a=candidate:') ?? false;
    const guestHasIce = decoded.payload.sdp.includes('a=candidate:');
    if (
      !hostHasIce &&
      !guestHasIce &&
      decoded.payload.sessionId &&
      decoded.payload.sessionId === this.sessionId
    ) {
      this.attachSameBrowserFallback(this.sessionId);
      this.localBc?.postMessage({ from: 'host', control: 'host_ready' });
    }

    return {
      playerName: decoded.payload.playerName,
      deckName: decoded.payload.deckName,
    };
  }

  /**
   * GUEST STEP 1: Accept the Host's Invite Code and generate a compact Answer Code.
   */
  async joinWithHostOffer(
    offerCode: string,
    meta: { playerName: string; deckName: string }
  ): Promise<{
    answerCode: string;
    hostName: string;
    hostDeckName: string;
  }> {
    const decoded = decodeSignalPayload(offerCode, 'offer');
    if (!decoded.ok) {
      throw new Error(decoded.error);
    }

    this.role = 'guest';
    this.setStatus('gathering', 'Generating direct peer Answer Code…');
    const pc = this.createPeerConnection();
    this.sessionId = decoded.payload.sessionId ?? '';

    pc.ondatachannel = (ev: RTCDataChannelEvent) => {
      if (this.pc !== pc) return;
      this.attachDataChannel(ev.channel);
    };

    await pc.setRemoteDescription({
      type: 'offer',
      sdp: decoded.payload.sdp,
    });

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.waitForIceGatheringComplete(pc);

    const localSdp = pc.localDescription?.sdp;
    if (!localSdp) {
      this.setStatus('error', 'Failed to generate local WebRTC answer.');
      throw new Error('Failed to generate local WebRTC answer.');
    }

    const hostHasIce = decoded.payload.sdp.includes('a=candidate:');
    const guestHasIce = localSdp.includes('a=candidate:');
    if (!hostHasIce && !guestHasIce && this.sessionId) {
      this.attachSameBrowserFallback(this.sessionId);
    }

    this.setStatus(
      'connecting',
      'Send this Answer Code back to the Host to finish connecting.'
    );

    const answerCode = encodeSignalPayload({
      v: 1,
      kind: 'answer',
      sdp: localSdp,
      playerName: meta.playerName,
      deckName: meta.deckName,
      sessionId: this.sessionId || undefined,
    });

    return {
      answerCode,
      hostName: decoded.payload.playerName,
      hostDeckName: decoded.payload.deckName,
    };
  }

  send(msg: P2PWireMessage): boolean {
    if (this.dc && this.dc.readyState === 'open') {
      this.msgCounter += 1;
      const frames = splitMessageIntoFrames(msg, `m${this.msgCounter}`);
      for (const frame of frames) {
        this.dc.send(frame);
      }
      return true;
    }
    if (this.localBc && this.localBcReady) {
      this.msgCounter += 1;
      const frames = splitMessageIntoFrames(msg, `m${this.msgCounter}`);
      for (const frame of frames) {
        this.localBc.postMessage({ from: this.role, raw: frame });
      }
      return true;
    }
    return false;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = window.setInterval(() => {
      if (this.isOpen()) {
        this.send({ type: 'ping', ts: Date.now() });
      }
    }, 5000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  close(notifyIdle = true): void {
    this.stopHeartbeat();
    this.reassembler.clear();
    this.closeLocalBc();
    if (this.dc) {
      try {
        this.dc.onopen = null;
        this.dc.onclose = null;
        this.dc.onerror = null;
        this.dc.onmessage = null;
        this.dc.close();
      } catch {
        // Ignore teardown errors
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.onconnectionstatechange = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.ondatachannel = null;
        this.pc.close();
      } catch {
        // Ignore teardown errors
      }
      this.pc = null;
    }
    if (notifyIdle) {
      this.role = null;
      this.sessionId = '';
      this.setStatus('idle');
    }
  }
}
