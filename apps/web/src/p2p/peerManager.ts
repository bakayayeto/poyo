import type {
  FileMetaPayload,
  NotesAppMessage,
  NotesWireMessage,
  PeerStatus,
  SignalingMessage,
  SignalingMode,
} from '../types';
import { generateId } from '../utils/format';
import {
  decryptString,
  encryptString,
  exportKeyBase64,
  generateEphemeralKey,
  importKeyBase64,
  isCryptoSupported,
} from './crypto';
import {
  BUFFERED_LOW_THRESHOLD,
  FileReceiver,
  sendFileOverChannel,
  type TransferProgress,
} from './fileTransfer';

export interface PeerManagerCallbacks {
  onStatusChange: (status: PeerStatus) => void;
  onSignalingModeChange: (mode: SignalingMode) => void;
  onEncryptionChange: (enabled: boolean) => void;
  onNotesMessage: (message: NotesAppMessage) => void;
  onIncomingFileStart: (meta: FileMetaPayload) => void;
  onIncomingFileProgress: (progress: TransferProgress) => void;
  onIncomingFileComplete: (meta: FileMetaPayload, downloadUrl: string, speedMbps: number) => void;
  onIncomingFileError: (id: string, message: string) => void;
  onOutgoingFileProgress: (progress: TransferProgress) => void;
  onOutgoingFileComplete: (id: string) => void;
  onOutgoingFileError: (id: string, message: string) => void;
}

interface OutgoingQueueItem {
  id: string;
  file: File;
}

function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  const turnUrl = import.meta.env.VITE_TURN_URL?.trim();
  const turnUsername = import.meta.env.VITE_TURN_USERNAME?.trim();
  const turnCredential = import.meta.env.VITE_TURN_CREDENTIAL?.trim();

  if (turnUrl) {
    const turnServer: RTCIceServer = { urls: turnUrl };
    if (turnUsername) turnServer.username = turnUsername;
    if (turnCredential) turnServer.credential = turnCredential;
    servers.push(turnServer);
  }

  return servers;
}

function hashTopic(roomId: string): string {
  // Deterministic 64-bit FNV-1a pair for collision-resistant, opaque topic name
  const seed = `poyo-rtc-v1::${roomId.trim().toUpperCase()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `poyo-sig-${part1}${part2}`;
}

function isLocalhostOrigin(): boolean {
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export class PeerManager {
  private readonly roomId: string;
  private readonly peerId: string;
  private readonly relayTopic: string;
  private readonly callbacks: PeerManagerCallbacks;

  private ws: WebSocket | null = null;
  private wsConnectTimer: number | null = null;
  private relayWs: WebSocket | null = null;
  private broadcastChannel: BroadcastChannel | null = null;
  private signalingMode: SignalingMode = 'ws';
  private seenMsgIds = new Set<string>();

  private pc: RTCPeerConnection | null = null;
  private filesChannel: RTCDataChannel | null = null;
  private notesChannel: RTCDataChannel | null = null;
  private remotePeerId: string | null = null;
  private isInitiator = false;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];

  private e2eKey: CryptoKey | null = null;
  private e2eActive = false;
  private remoteSupportsCrypto = false;
  private handshakeSent = false;

  private readonly fileReceiver: FileReceiver;
  private outgoingQueue: OutgoingQueueItem[] = [];
  private isSendingFiles = false;
  private destroyed = false;

  constructor(roomId: string, callbacks: PeerManagerCallbacks) {
    this.roomId = roomId.trim().toUpperCase();
    this.peerId = generateId();
    this.relayTopic = hashTopic(this.roomId);
    this.callbacks = callbacks;

    this.fileReceiver = new FileReceiver(
      () => (this.e2eActive ? this.e2eKey : null),
      {
        onStart: (meta) => this.callbacks.onIncomingFileStart(meta),
        onProgress: (progress) => this.callbacks.onIncomingFileProgress(progress),
        onComplete: (meta, downloadUrl, speedMbps) =>
          this.callbacks.onIncomingFileComplete(meta, downloadUrl, speedMbps),
        onError: (id, message) => this.callbacks.onIncomingFileError(id, message),
      }
    );
  }

  connect(): void {
    this.destroyed = false;
    this.callbacks.onStatusChange('waiting');

    const configuredUrl = import.meta.env.VITE_SIGNALING_URL?.trim();
    if (configuredUrl) {
      this.initCustomWebSocketSignaling(configuredUrl);
      return;
    }

    if (isLocalhostOrigin()) {
      this.initCustomWebSocketSignaling('ws://localhost:8080');
      return;
    }

    // Hosted HTTPS site without a dedicated signaling server:
    // pair across devices via public WSS relay + BroadcastChannel for instant local tabs.
    this.activateRelayAndLocalFallback();
  }

  disconnect(): void {
    this.destroyed = true;

    if (this.wsConnectTimer !== null) {
      window.clearTimeout(this.wsConnectTimer);
      this.wsConnectTimer = null;
    }

    this.sendSignal({ type: 'leave', roomId: this.roomId, peerId: this.peerId });

    this.cleanupPeerConnection();

    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      this.ws = null;
    }

    if (this.relayWs) {
      this.relayWs.onopen = null;
      this.relayWs.onmessage = null;
      this.relayWs.onerror = null;
      this.relayWs.onclose = null;
      if (
        this.relayWs.readyState === WebSocket.OPEN ||
        this.relayWs.readyState === WebSocket.CONNECTING
      ) {
        this.relayWs.close();
      }
      this.relayWs = null;
    }

    if (this.broadcastChannel) {
      this.broadcastChannel.onmessage = null;
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }

    this.outgoingQueue = [];
    this.isSendingFiles = false;
    this.seenMsgIds.clear();
    this.fileReceiver.reset();
  }

  enqueueFiles(items: OutgoingQueueItem[]): void {
    this.outgoingQueue.push(...items);
    void this.drainOutgoingQueue();
  }

  async sendNotesAppMessage(message: NotesAppMessage): Promise<void> {
    if (!this.notesChannel || this.notesChannel.readyState !== 'open') {
      return;
    }

    if (this.e2eActive && this.e2eKey) {
      const encrypted = await encryptString(this.e2eKey, JSON.stringify(message));
      const wire: NotesWireMessage = {
        type: 'enc',
        iv: encrypted.iv,
        data: encrypted.data,
      };
      this.notesChannel.send(JSON.stringify(wire));
      return;
    }

    this.notesChannel.send(JSON.stringify(message));
  }

  private initCustomWebSocketSignaling(signalingUrl: string): void {
    try {
      const ws = new WebSocket(signalingUrl);
      this.ws = ws;

      let opened = false;
      this.wsConnectTimer = window.setTimeout(() => {
        if (!opened && !this.destroyed) {
          ws.close();
          this.activateRelayAndLocalFallback();
        }
      }, 1500);

      ws.onopen = () => {
        opened = true;
        if (this.wsConnectTimer !== null) {
          window.clearTimeout(this.wsConnectTimer);
          this.wsConnectTimer = null;
        }
        if (this.destroyed) {
          ws.close();
          return;
        }
        this.signalingMode = 'ws';
        this.callbacks.onSignalingModeChange('ws');
        this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as SignalingMessage;
          void this.handleSignalingMessage(msg);
        } catch {
          // Ignore malformed signaling messages
        }
      };

      ws.onerror = () => {
        if (!opened && !this.destroyed) {
          this.activateRelayAndLocalFallback();
        }
      };

      ws.onclose = () => {
        if (this.wsConnectTimer !== null) {
          window.clearTimeout(this.wsConnectTimer);
          this.wsConnectTimer = null;
        }
        if (!this.destroyed && !opened) {
          this.activateRelayAndLocalFallback();
        }
      };
    } catch {
      this.activateRelayAndLocalFallback();
    }
  }

  private activateRelayAndLocalFallback(): void {
    if (this.destroyed) return;

    if (!this.broadcastChannel && typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(`poyo-${this.roomId}`);
      this.broadcastChannel = channel;

      channel.onmessage = (event: MessageEvent<SignalingMessage>) => {
        const msg = event.data;
        if (!msg || msg.peerId === this.peerId) return;
        if (msg.targetId && msg.targetId !== this.peerId) return;
        void this.handleSignalingMessage(msg);
      };

      this.signalingMode = 'local';
      this.callbacks.onSignalingModeChange('local');
      this.broadcastChannel.postMessage({
        type: 'join',
        msgId: generateId(),
        roomId: this.roomId,
        peerId: this.peerId,
      } satisfies SignalingMessage);
    }

    if (this.relayWs) return;

    try {
      const relay = new WebSocket(`wss://ntfy.sh/${this.relayTopic}/ws`);
      this.relayWs = relay;

      relay.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const envelope = JSON.parse(event.data) as { event?: string; message?: string };
          if (envelope.event === 'open') {
            if (this.destroyed) return;
            this.signalingMode = 'relay';
            this.callbacks.onSignalingModeChange('relay');
            this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
            return;
          }
          if (envelope.event === 'message' && typeof envelope.message === 'string') {
            const msg = JSON.parse(envelope.message) as SignalingMessage;
            if (!msg || msg.peerId === this.peerId) return;
            if (msg.targetId && msg.targetId !== this.peerId) return;
            void this.handleSignalingMessage(msg);
          }
        } catch {
          // Ignore non-JSON relay frames
        }
      };

      relay.onerror = () => {
        if (!this.destroyed && this.signalingMode !== 'local') {
          this.signalingMode = 'local';
          this.callbacks.onSignalingModeChange('local');
        }
      };
    } catch {
      this.signalingMode = 'local';
      this.callbacks.onSignalingModeChange('local');
    }
  }

  private sendSignal(message: SignalingMessage): void {
    const withId: SignalingMessage = message.msgId
      ? message
      : { ...message, msgId: generateId() };

    if (this.signalingMode === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(withId));
      return;
    }

    if (this.broadcastChannel) {
      this.broadcastChannel.postMessage(withId);
    }

    if (this.relayWs && this.relayWs.readyState === WebSocket.OPEN) {
      void fetch(`https://ntfy.sh/${this.relayTopic}`, {
        method: 'POST',
        body: JSON.stringify(withId),
        keepalive: withId.type === 'leave',
      }).catch(() => {
        // Relay post failed; local BroadcastChannel remains active
      });
    }
  }

  private async handleSignalingMessage(msg: SignalingMessage): Promise<void> {
    if (this.destroyed) return;

    if (msg.msgId) {
      if (this.seenMsgIds.has(msg.msgId)) return;
      this.seenMsgIds.add(msg.msgId);
      if (this.seenMsgIds.size > 200) {
        const first = this.seenMsgIds.values().next().value;
        if (first) this.seenMsgIds.delete(first);
      }
    }

    switch (msg.type) {
      case 'joined': {
        const otherPeer = msg.peers?.find((id) => id !== this.peerId);
        if (otherPeer) {
          await this.pairWithPeer(otherPeer);
        }
        break;
      }

      case 'join': {
        // Received via BroadcastChannel or public WSS relay from another peer
        if (!msg.peerId || msg.peerId === this.peerId) return;
        this.sendSignal({
          type: 'peer-joined',
          roomId: this.roomId,
          peerId: this.peerId,
          targetId: msg.peerId,
        });
        await this.pairWithPeer(msg.peerId);
        break;
      }

      case 'peer-joined': {
        if (!msg.peerId || msg.peerId === this.peerId) return;
        await this.pairWithPeer(msg.peerId);
        break;
      }

      case 'offer': {
        if (!msg.peerId || !msg.sdp) return;
        if (this.remotePeerId && this.remotePeerId !== msg.peerId) return;

        this.remotePeerId = msg.peerId;
        this.isInitiator = false;

        if (!this.pc) {
          this.createPeerConnection(false);
        }

        const pc = this.pc;
        if (!pc) return;

        this.callbacks.onStatusChange('connecting');
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await this.flushIceCandidates();

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        this.sendSignal({
          type: 'answer',
          roomId: this.roomId,
          peerId: this.peerId,
          targetId: msg.peerId,
          sdp: answer,
        });
        break;
      }

      case 'answer': {
        if (!msg.sdp || !this.pc) return;
        if (this.pc.signalingState !== 'have-local-offer') return;
        await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await this.flushIceCandidates();
        break;
      }

      case 'ice-candidate': {
        if (!msg.candidate) return;
        if (this.pc && this.pc.remoteDescription) {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          } catch {
            // Ignore stale candidates
          }
        } else {
          this.pendingIceCandidates.push(msg.candidate);
        }
        break;
      }

      case 'peer-left':
      case 'leave': {
        if (msg.peerId && msg.peerId === this.remotePeerId) {
          this.cleanupPeerConnection();
          this.callbacks.onStatusChange('waiting');
        }
        break;
      }
    }
  }

  private async pairWithPeer(otherPeerId: string): Promise<void> {
    if (this.remotePeerId === otherPeerId && this.pc) {
      return;
    }

    this.cleanupPeerConnection();
    this.remotePeerId = otherPeerId;

    // Deterministic tie-breaker avoids offer glare between simultaneous joiners
    const shouldInitiate = this.peerId > otherPeerId;
    this.isInitiator = shouldInitiate;

    this.createPeerConnection(shouldInitiate);
    this.callbacks.onStatusChange('connecting');

    if (shouldInitiate && this.pc) {
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);

      this.sendSignal({
        type: 'offer',
        roomId: this.roomId,
        peerId: this.peerId,
        targetId: otherPeerId,
        sdp: offer,
      });
    }
  }

  private createPeerConnection(isInitiator: boolean): void {
    const pc = new RTCPeerConnection({
      iceServers: buildIceServers(),
    });

    this.pc = pc;
    this.pendingIceCandidates = [];
    this.e2eKey = null;
    this.e2eActive = false;
    this.remoteSupportsCrypto = false;
    this.handshakeSent = false;
    this.callbacks.onEncryptionChange(false);

    pc.onicecandidate = (event) => {
      if (event.candidate && this.remotePeerId) {
        this.sendSignal({
          type: 'ice-candidate',
          roomId: this.roomId,
          peerId: this.peerId,
          targetId: this.remotePeerId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        this.updateChannelReadiness();
      } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        this.cleanupPeerConnection();
        this.callbacks.onStatusChange('waiting');
      }
    };

    if (isInitiator) {
      const files = pc.createDataChannel('files', { ordered: true });
      const notes = pc.createDataChannel('notes', { ordered: true });
      this.bindFilesChannel(files);
      this.bindNotesChannel(notes);
    } else {
      pc.ondatachannel = (event) => {
        if (event.channel.label === 'files') {
          this.bindFilesChannel(event.channel);
        } else if (event.channel.label === 'notes') {
          this.bindNotesChannel(event.channel);
        }
      };
    }
  }

  private bindFilesChannel(channel: RTCDataChannel): void {
    this.filesChannel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = BUFFERED_LOW_THRESHOLD;

    channel.onopen = () => {
      this.updateChannelReadiness();
      void this.drainOutgoingQueue();
    };

    channel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer || event.data instanceof Blob) {
        this.fileReceiver.enqueueChunk(event.data);
      }
    };

    channel.onclose = () => {
      if (this.filesChannel === channel) {
        this.filesChannel = null;
      }
    };
  }

  private bindNotesChannel(channel: RTCDataChannel): void {
    this.notesChannel = channel;

    channel.onopen = () => {
      this.updateChannelReadiness();
      this.startCryptoHandshake();
    };

    channel.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      void this.handleNotesWireMessage(event.data);
    };

    channel.onclose = () => {
      if (this.notesChannel === channel) {
        this.notesChannel = null;
      }
    };
  }

  private updateChannelReadiness(): void {
    const filesOpen = this.filesChannel?.readyState === 'open';
    const notesOpen = this.notesChannel?.readyState === 'open';
    if (filesOpen && notesOpen) {
      this.callbacks.onStatusChange('connected');
    }
  }

  private startCryptoHandshake(): void {
    if (this.handshakeSent || !this.notesChannel || this.notesChannel.readyState !== 'open') {
      return;
    }
    this.handshakeSent = true;
    const hello: NotesWireMessage = {
      type: 'hello',
      supportsCrypto: isCryptoSupported(),
    };
    this.notesChannel.send(JSON.stringify(hello));
  }

  private async handleNotesWireMessage(raw: string): Promise<void> {
    let msg: NotesWireMessage;
    try {
      msg = JSON.parse(raw) as NotesWireMessage;
    } catch {
      return;
    }

    if (msg.type === 'hello') {
      this.remoteSupportsCrypto = msg.supportsCrypto;
      if (
        this.isInitiator &&
        this.remoteSupportsCrypto &&
        isCryptoSupported() &&
        !this.e2eKey &&
        this.notesChannel?.readyState === 'open'
      ) {
        const key = await generateEphemeralKey();
        this.e2eKey = key;
        const exported = await exportKeyBase64(key);
        const keyMsg: NotesWireMessage = { type: 'e2e-key', key: exported };
        this.notesChannel.send(JSON.stringify(keyMsg));
      }
      return;
    }

    if (msg.type === 'e2e-key') {
      if (!isCryptoSupported()) return;
      try {
        this.e2eKey = await importKeyBase64(msg.key);
        this.e2eActive = true;
        this.callbacks.onEncryptionChange(true);
        if (this.notesChannel?.readyState === 'open') {
          const ack: NotesWireMessage = { type: 'e2e-ready' };
          this.notesChannel.send(JSON.stringify(ack));
        }
      } catch {
        this.e2eKey = null;
        this.e2eActive = false;
      }
      return;
    }

    if (msg.type === 'e2e-ready') {
      if (this.e2eKey) {
        this.e2eActive = true;
        this.callbacks.onEncryptionChange(true);
      }
      return;
    }

    if (msg.type === 'enc') {
      if (!this.e2eKey) return;
      try {
        const plaintext = await decryptString(this.e2eKey, msg.iv, msg.data);
        const appMessage = JSON.parse(plaintext) as NotesAppMessage;
        this.dispatchAppMessage(appMessage);
      } catch {
        // Ignore undecryptable payload
      }
      return;
    }

    this.dispatchAppMessage(msg);
  }

  private dispatchAppMessage(message: NotesAppMessage): void {
    if (message.type === 'file-meta') {
      this.fileReceiver.enqueueMeta(message.meta);
      return;
    }
    if (message.type === 'file-complete') {
      return;
    }
    this.callbacks.onNotesMessage(message);
  }

  private async drainOutgoingQueue(): Promise<void> {
    if (this.isSendingFiles) return;
    if (!this.filesChannel || this.filesChannel.readyState !== 'open') return;

    this.isSendingFiles = true;
    try {
      while (this.outgoingQueue.length > 0) {
        if (!this.filesChannel || this.filesChannel.readyState !== 'open') {
          break;
        }
        const item = this.outgoingQueue.shift();
        if (!item) break;

        try {
          await sendFileOverChannel({
            id: item.id,
            file: item.file,
            filesChannel: this.filesChannel,
            sendControl: (message) => this.sendNotesAppMessage(message),
            getKey: () => (this.e2eActive ? this.e2eKey : null),
            onProgress: (progress) => this.callbacks.onOutgoingFileProgress(progress),
          });
          this.callbacks.onOutgoingFileComplete(item.id);
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : 'Transfer failed';
          this.callbacks.onOutgoingFileError(item.id, errorMessage);
        }
      }
    } finally {
      this.isSendingFiles = false;
    }
  }

  private async flushIceCandidates(): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription) return;
    const queued = this.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale candidates
      }
    }
  }

  private cleanupPeerConnection(): void {
    this.pendingIceCandidates = [];
    this.remotePeerId = null;
    this.e2eKey = null;
    this.e2eActive = false;
    this.remoteSupportsCrypto = false;
    this.handshakeSent = false;
    this.callbacks.onEncryptionChange(false);

    if (this.filesChannel) {
      this.filesChannel.onopen = null;
      this.filesChannel.onmessage = null;
      this.filesChannel.onclose = null;
      this.filesChannel.close();
      this.filesChannel = null;
    }

    if (this.notesChannel) {
      this.notesChannel.onopen = null;
      this.notesChannel.onmessage = null;
      this.notesChannel.onclose = null;
      this.notesChannel.close();
      this.notesChannel = null;
    }

    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.ondatachannel = null;
      this.pc.close();
      this.pc = null;
    }

    this.fileReceiver.reset();
  }
}
