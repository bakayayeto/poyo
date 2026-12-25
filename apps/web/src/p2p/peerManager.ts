import type {
  ConnectionTransport,
  DeviceType,
  FileMetaPayload,
  NotesAppMessage,
  NotesWireMessage,
  PeerStatus,
  RelayNoteEnvelope,
  SignalingMessage,
  SignalingMode,
} from '../types';
import { detectDeviceType, generateId } from '../utils/format';
import {
  decryptString,
  deriveRoomKey,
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
import { MqttRelay } from './mqttRelay';

export interface PeerManagerCallbacks {
  onStatusChange: (status: PeerStatus, transport: ConnectionTransport) => void;
  onSignalingModeChange: (mode: SignalingMode) => void;
  onEncryptionChange: (enabled: boolean) => void;
  onNotesMessage: (message: NotesAppMessage) => void;
  onIncomingFileStart: (meta: FileMetaPayload) => void;
  onIncomingFileProgress: (progress: TransferProgress) => void;
  onIncomingFileComplete: (
    meta: FileMetaPayload,
    downloadUrl: string,
    speedMbps: number,
    blob: Blob,
    verifiedLossless: boolean
  ) => void;
  onIncomingFileError: (id: string, message: string) => void;
  onOutgoingFileProgress: (progress: TransferProgress) => void;
  onOutgoingFileComplete: (id: string) => void;
  onOutgoingFileError: (id: string, message: string) => void;
}

interface OutgoingQueueItem {
  id: string;
  file: File;
}

const DISCOVERY_INTERVAL_MS = 3500;
const ICE_GATHER_WAIT_MS = 1000;

function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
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
  const seed = `poyo-rtc-v2::${roomId.trim().toUpperCase()}`;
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
  return `poyo/v2/${part1}${part2}`;
}

function isLocalhostOrigin(): boolean {
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      resolve();
    };

    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };

    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onStateChange);
  });
}

export class PeerManager {
  private readonly roomId: string;
  private readonly peerId: string;
  private readonly relayTopic: string;
  private readonly deviceType: DeviceType;
  private readonly callbacks: PeerManagerCallbacks;

  private ws: WebSocket | null = null;
  private wsConnectTimer: number | null = null;
  private mqttRelay: MqttRelay | null = null;
  private discoveryTimer: number | null = null;
  private broadcastChannel: BroadcastChannel | null = null;
  private signalingMode: SignalingMode = 'ws';
  private seenMsgIds = new Set<string>();

  private pc: RTCPeerConnection | null = null;
  private filesChannel: RTCDataChannel | null = null;
  private notesChannel: RTCDataChannel | null = null;
  private remotePeerId: string | null = null;
  private relayPeerDetected = false;
  private isInitiator = false;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private pendingNotesQueue: NotesAppMessage[] = [];

  private roomKeyPromise: Promise<CryptoKey | null>;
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
    this.deviceType = detectDeviceType();
    this.callbacks = callbacks;
    this.roomKeyPromise = deriveRoomKey(this.roomId);

    this.fileReceiver = new FileReceiver(
      () => (this.e2eActive ? this.e2eKey : null),
      {
        onStart: (meta) => this.callbacks.onIncomingFileStart(meta),
        onProgress: (progress) => this.callbacks.onIncomingFileProgress(progress),
        onComplete: (meta, downloadUrl, speedMbps, blob, verifiedLossless) =>
          this.callbacks.onIncomingFileComplete(
            meta,
            downloadUrl,
            speedMbps,
            blob,
            verifiedLossless
          ),
        onError: (id, message) => this.callbacks.onIncomingFileError(id, message),
      }
    );
  }

  connect(): void {
    this.destroyed = false;
    this.relayPeerDetected = false;
    this.emitStatus();

    document.addEventListener('visibilitychange', this.handleVisibilityOrOnline);
    window.addEventListener('online', this.handleVisibilityOrOnline);

    const configuredUrl = import.meta.env.VITE_SIGNALING_URL?.trim();
    if (configuredUrl) {
      this.initCustomWebSocketSignaling(configuredUrl);
      return;
    }

    if (isLocalhostOrigin()) {
      this.initCustomWebSocketSignaling('ws://localhost:8080');
      return;
    }

    this.activateRelayAndLocalFallback();
  }

  disconnect(): void {
    this.destroyed = true;

    document.removeEventListener('visibilitychange', this.handleVisibilityOrOnline);
    window.removeEventListener('online', this.handleVisibilityOrOnline);

    if (this.wsConnectTimer !== null) {
      window.clearTimeout(this.wsConnectTimer);
      this.wsConnectTimer = null;
    }
    if (this.discoveryTimer !== null) {
      window.clearInterval(this.discoveryTimer);
      this.discoveryTimer = null;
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

    if (this.mqttRelay) {
      this.mqttRelay.disconnect();
      this.mqttRelay = null;
    }

    if (this.broadcastChannel) {
      this.broadcastChannel.onmessage = null;
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }

    this.outgoingQueue = [];
    this.pendingNotesQueue = [];
    this.isSendingFiles = false;
    this.relayPeerDetected = false;
    this.seenMsgIds.clear();
    this.fileReceiver.reset();
  }

  enqueueFiles(items: OutgoingQueueItem[]): void {
    this.outgoingQueue.push(...items);
    void this.drainOutgoingQueue();
  }

  retryConnection(): void {
    if (this.destroyed) return;
    if (this.mqttRelay) {
      this.mqttRelay.ensureConnected();
    }
    if (!this.isP2PReady()) {
      this.cleanupPeerConnection();
      this.emitStatus();
      this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
    }
  }

  async sendNotesAppMessage(message: NotesAppMessage): Promise<void> {
    const isP2POpen = this.notesChannel?.readyState === 'open';

    if (isP2POpen && this.notesChannel) {
      await this.sendDirectNotesMessage(this.notesChannel, message);
      return;
    }

    if (
      message.type === 'note-add' ||
      message.type === 'note-edit' ||
      message.type === 'note-pin' ||
      message.type === 'note-delete' ||
      message.type === 'notes-sync' ||
      message.type === 'room-title'
    ) {
      if (this.pendingNotesQueue.length < 100) {
        this.pendingNotesQueue.push(message);
      }
      await this.sendNoteOverRelay(message);
    }
  }

  private async sendDirectNotesMessage(
    channel: RTCDataChannel,
    message: NotesAppMessage
  ): Promise<void> {
    if (channel.readyState !== 'open') return;

    if (this.e2eActive && this.e2eKey) {
      const encrypted = await encryptString(this.e2eKey, JSON.stringify(message));
      const wire: NotesWireMessage = {
        type: 'enc',
        iv: encrypted.iv,
        data: encrypted.data,
      };
      channel.send(JSON.stringify(wire));
      return;
    }

    channel.send(JSON.stringify(message));
  }

  private async sendNoteOverRelay(message: NotesAppMessage): Promise<void> {
    const roomKey = await this.roomKeyPromise;
    let relayNote: RelayNoteEnvelope;

    if (roomKey) {
      const encrypted = await encryptString(roomKey, JSON.stringify(message));
      relayNote = { enc: true, iv: encrypted.iv, data: encrypted.data };
    } else {
      relayNote = { enc: false, raw: message };
    }

    this.sendSignal({
      type: 'note-relay',
      roomId: this.roomId,
      peerId: this.peerId,
      relayNote,
    });
  }

  private isP2PReady(): boolean {
    return (
      this.filesChannel?.readyState === 'open' &&
      this.notesChannel?.readyState === 'open'
    );
  }

  private emitStatus(): void {
    if (this.isP2PReady()) {
      this.callbacks.onStatusChange('connected', 'p2p');
      return;
    }
    if (this.relayPeerDetected) {
      this.callbacks.onStatusChange('connected', 'relay');
      return;
    }
    if (this.pc && this.remotePeerId) {
      this.callbacks.onStatusChange('connecting', 'none');
      return;
    }
    this.callbacks.onStatusChange('waiting', 'none');
  }

  private handleVisibilityOrOnline = (): void => {
    if (this.destroyed || document.visibilityState === 'hidden') return;

    if (this.signalingMode !== 'ws' && this.mqttRelay) {
      this.mqttRelay.ensureConnected();
    }

    if (!this.isP2PReady()) {
      this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
    }
  };

  private startDiscoveryBeacon(): void {
    if (this.discoveryTimer !== null) return;
    this.discoveryTimer = window.setInterval(() => {
      if (this.destroyed) return;
      if (this.isP2PReady()) return;

      if (
        !this.pc ||
        this.pc.connectionState === 'failed' ||
        this.pc.connectionState === 'closed'
      ) {
        this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
      }
    }, DISCOVERY_INTERVAL_MS);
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
      }, 1200);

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

    if (!this.mqttRelay) {
      const relay = new MqttRelay(this.relayTopic, {
        onReady: () => {
          if (this.destroyed) return;
          this.signalingMode = 'relay';
          this.callbacks.onSignalingModeChange('relay');
          this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
        },
        onMessage: (raw) => {
          if (this.destroyed) return;
          try {
            const msg = JSON.parse(raw) as SignalingMessage;
            if (!msg || msg.peerId === this.peerId) return;
            if (msg.targetId && msg.targetId !== this.peerId) return;
            void this.handleSignalingMessage(msg);
          } catch {
            // Ignore malformed relay payloads
          }
        },
        onDisconnect: () => {
          if (!this.destroyed && this.signalingMode === 'relay') {
            this.signalingMode = 'local';
            this.callbacks.onSignalingModeChange('local');
          }
        },
      });
      this.mqttRelay = relay;
      relay.connect();
    }

    this.startDiscoveryBeacon();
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

    if (this.mqttRelay && this.mqttRelay.isReady) {
      this.mqttRelay.publish(JSON.stringify(withId));
    }
  }

  private async handleSignalingMessage(msg: SignalingMessage): Promise<void> {
    if (this.destroyed) return;

    if (msg.msgId) {
      if (this.seenMsgIds.has(msg.msgId)) return;
      this.seenMsgIds.add(msg.msgId);
      if (this.seenMsgIds.size > 300) {
        const first = this.seenMsgIds.values().next().value;
        if (first) this.seenMsgIds.delete(first);
      }
    }

    switch (msg.type) {
      case 'note-relay': {
        if (!msg.relayNote) return;
        this.relayPeerDetected = true;
        this.emitStatus();
        try {
          if (msg.relayNote.enc && msg.relayNote.iv && msg.relayNote.data) {
            const roomKey = await this.roomKeyPromise;
            if (!roomKey) return;
            const plaintext = await decryptString(
              roomKey,
              msg.relayNote.iv,
              msg.relayNote.data
            );
            const appMessage = JSON.parse(plaintext) as NotesAppMessage;
            this.dispatchAppMessage(appMessage);
          } else if (msg.relayNote.raw) {
            this.dispatchAppMessage(msg.relayNote.raw);
          }
        } catch {
          // Ignore undecryptable relay note
        }
        break;
      }

      case 'joined': {
        const otherPeer = msg.peers?.find((id) => id !== this.peerId);
        if (otherPeer) {
          this.relayPeerDetected = true;
          await this.pairWithPeer(otherPeer);
        }
        break;
      }

      case 'join': {
        if (!msg.peerId || msg.peerId === this.peerId) return;
        const alreadyConnectedToSamePeer =
          this.remotePeerId === msg.peerId && this.isP2PReady();
        if (alreadyConnectedToSamePeer) return;

        this.relayPeerDetected = true;
        this.emitStatus();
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
        this.relayPeerDetected = true;
        this.emitStatus();
        await this.pairWithPeer(msg.peerId);
        break;
      }

      case 'offer': {
        if (!msg.peerId || !msg.sdp) return;
        if (this.remotePeerId && this.remotePeerId !== msg.peerId && this.isP2PReady()) {
          return;
        }

        if (
          this.pc &&
          (this.pc.signalingState !== 'stable' ||
            this.pc.connectionState === 'failed' ||
            this.pc.connectionState === 'closed')
        ) {
          this.cleanupPeerConnection();
        }

        this.remotePeerId = msg.peerId;
        this.relayPeerDetected = true;
        this.isInitiator = false;

        if (!this.pc) {
          this.createPeerConnection(false);
        }

        const pc = this.pc;
        if (!pc) return;

        this.emitStatus();
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await this.flushIceCandidates();

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        if (this.signalingMode === 'relay') {
          await waitForIceGathering(pc, ICE_GATHER_WAIT_MS);
        }

        if (this.destroyed || this.pc !== pc) return;
        const finalAnswer = pc.localDescription ?? answer;
        this.sendSignal({
          type: 'answer',
          roomId: this.roomId,
          peerId: this.peerId,
          targetId: msg.peerId,
          sdp: { type: finalAnswer.type, sdp: finalAnswer.sdp },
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
          this.relayPeerDetected = false;
          this.cleanupPeerConnection();
          this.emitStatus();
        }
        break;
      }
    }
  }

  private async pairWithPeer(otherPeerId: string): Promise<void> {
    if (
      this.remotePeerId === otherPeerId &&
      this.pc &&
      this.pc.connectionState !== 'failed' &&
      this.pc.connectionState !== 'closed'
    ) {
      return;
    }

    this.cleanupPeerConnection();
    this.remotePeerId = otherPeerId;

    const shouldInitiate = this.peerId > otherPeerId;
    this.isInitiator = shouldInitiate;

    this.createPeerConnection(shouldInitiate);
    this.emitStatus();

    if (shouldInitiate && this.pc) {
      const pc = this.pc;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      if (this.signalingMode === 'relay') {
        await waitForIceGathering(pc, ICE_GATHER_WAIT_MS);
      }

      if (this.destroyed || this.pc !== pc) return;
      const finalOffer = pc.localDescription ?? offer;

      this.sendSignal({
        type: 'offer',
        roomId: this.roomId,
        peerId: this.peerId,
        targetId: otherPeerId,
        sdp: { type: finalOffer.type, sdp: finalOffer.sdp },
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
        this.emitStatus();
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
        this.emitStatus();
      }
    };
  }

  private bindNotesChannel(channel: RTCDataChannel): void {
    this.notesChannel = channel;

    channel.onopen = () => {
      this.updateChannelReadiness();
      this.startCryptoHandshake();
      void this.flushPendingNotes();
    };

    channel.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      void this.handleNotesWireMessage(event.data);
    };

    channel.onclose = () => {
      if (this.notesChannel === channel) {
        this.notesChannel = null;
        this.emitStatus();
      }
    };
  }

  private async flushPendingNotes(): Promise<void> {
    if (!this.notesChannel || this.notesChannel.readyState !== 'open') return;
    const queued = this.pendingNotesQueue.splice(0);
    for (const msg of queued) {
      await this.sendDirectNotesMessage(this.notesChannel, msg);
    }
  }

  private updateChannelReadiness(): void {
    this.emitStatus();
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
            device: this.deviceType,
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
