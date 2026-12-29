import type {
  ConnectedPeerInfo,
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
import { normalizeIp } from './ipResolver';
import {
  computeBlobSha256,
  decryptBase64ToBytes,
  decryptString,
  deriveRoomKey,
  encryptBytesToBase64,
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
  type FileWritableHandle,
  type TransferProgress,
} from './fileTransfer';
import { getCustomDisplayName } from './friendsManager';
import { MqttRelay } from './mqttRelay';

export interface PeerManagerCallbacks {
  onStatusChange: (
    status: PeerStatus,
    transport: ConnectionTransport,
    peerCount: number
  ) => void;
  onSignalingModeChange: (mode: SignalingMode) => void;
  onEncryptionChange: (enabled: boolean) => void;
  onNotesMessage: (message: NotesAppMessage) => void;
  onIncomingFileStart: (meta: FileMetaPayload, viaRelay: boolean) => void;
  onIncomingFileProgress: (progress: TransferProgress) => void;
  onIncomingFileComplete: (
    meta: FileMetaPayload,
    downloadUrl: string | undefined,
    speedMbps: number,
    blob: Blob | undefined,
    verifiedLossless: boolean,
    streamedToDisk: boolean,
    viaRelay: boolean
  ) => void;
  onIncomingFileError: (id: string, message: string) => void;
  onOutgoingFileProgress: (progress: TransferProgress) => void;
  onOutgoingFileComplete: (id: string, viaRelay: boolean) => void;
  onOutgoingFileError: (id: string, message: string) => void;
  onPeersChange?: (peers: ConnectedPeerInfo[]) => void;
  onBannedPeerAttempt?: (ip: string, peerId: string) => void;
  requestDiskWriter?: (meta: FileMetaPayload) => Promise<FileWritableHandle | null>;
}

interface OutgoingQueueItem {
  id: string;
  file: File;
  startOffset?: number;
  targetPeerId?: string;
}

interface PeerSlot {
  peerId: string;
  pc: RTCPeerConnection | null;
  filesChannel: RTCDataChannel | null;
  notesChannel: RTCDataChannel | null;
  isInitiator: boolean;
  pendingIceCandidates: RTCIceCandidateInit[];
  e2eKey: CryptoKey | null;
  e2eActive: boolean;
  remoteSupportsCrypto: boolean;
  handshakeSent: boolean;
  fileReceiver: FileReceiver;
  seenViaRelay: boolean;
  lastSeenAt: number;
  connectedAt: number;
  friendId?: string;
  name?: string;
  device?: DeviceType;
  ip?: string;
}

interface IncomingRelayFile {
  meta: FileMetaPayload;
  chunks: Map<number, Uint8Array<ArrayBuffer>>;
  totalChunks: number;
  receivedBytes: number;
  startedAt: number;
}

const DISCOVERY_INTERVAL_MS = 3500;
const ICE_GATHER_WAIT_MS = 1000;
const RELAY_PEER_TTL_MS = 22_000;
const RELAY_FILE_MAX_BYTES = 2 * 1024 * 1024; // 2 MB encrypted relay fallback for strict cellular NATs
const RELAY_CHUNK_BYTES = 44 * 1024; // 44 KB raw -> ~60 KB base64 (safe for MQTT brokers)

function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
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

  // Multi-peer mesh: supports 2, 3, 4+ simultaneous devices in a room
  private peers = new Map<string, PeerSlot>();
  private bannedIps = new Set<string>();
  private bannedPeerIds = new Set<string>();
  private localProfile: { friendId: string; name?: string; ip?: string } | null = null;
  private pendingNotesQueue: NotesAppMessage[] = [];
  private roomKeyPromise: Promise<CryptoKey | null>;

  // Outgoing queue + recent sent files map (enables byte-offset resumable transfers)
  private outgoingQueue: OutgoingQueueItem[] = [];
  private sentFilesById = new Map<string, File>();
  private incomingRelayFiles = new Map<string, IncomingRelayFile>();
  private isSendingFiles = false;
  private destroyed = false;

  constructor(roomId: string, callbacks: PeerManagerCallbacks) {
    this.roomId = roomId.trim().toUpperCase();
    this.peerId = generateId();
    this.relayTopic = hashTopic(this.roomId);
    this.deviceType = detectDeviceType();
    this.callbacks = callbacks;
    this.roomKeyPromise = deriveRoomKey(this.roomId);
  }

  connect(): void {
    this.destroyed = false;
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

    for (const slot of this.peers.values()) {
      this.cleanupPeerSlot(slot, true);
    }
    this.peers.clear();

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
    this.sentFilesById.clear();
    this.incomingRelayFiles.clear();
    this.isSendingFiles = false;
    this.seenMsgIds.clear();
  }

  enqueueFiles(items: OutgoingQueueItem[]): void {
    for (const item of items) {
      this.sentFilesById.set(item.id, item.file);
      if (this.sentFilesById.size > 12) {
        const oldest = this.sentFilesById.keys().next().value;
        if (oldest) this.sentFilesById.delete(oldest);
      }
    }
    this.outgoingQueue.push(...items);
    void this.drainOutgoingQueue();
  }

  retryConnection(): void {
    if (this.destroyed) return;
    if (this.mqttRelay) {
      this.mqttRelay.ensureConnected();
    }
    for (const slot of this.peers.values()) {
      if (!this.isSlotP2PReady(slot)) {
        this.cleanupPeerSlot(slot, false);
      }
    }
    this.emitStatus();
    this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
  }

  /** Zero-Internet Hotspot Handshake Step 1: Device 1 generates a bundled-ICE Offer code */
  async createOfflineOffer(): Promise<string> {
    const slot = this.getOrCreatePeerSlot('offline-peer');
    this.cleanupPeerSlot(slot, false);
    slot.isInitiator = true;
    this.createPeerConnectionForSlot(slot, true);
    const pc = slot.pc;
    if (!pc) throw new Error('Unable to create WebRTC peer connection');

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 1500);

    const desc = pc.localDescription ?? offer;
    return btoa(JSON.stringify({ t: desc.type, s: desc.sdp }));
  }

  /** Zero-Internet Hotspot Handshake Step 2: Device 2 accepts Offer code and returns Answer code */
  async acceptOfflineOffer(encodedOffer: string): Promise<string> {
    const parsed = JSON.parse(atob(encodedOffer.trim())) as { t?: RTCSdpType; s?: string };
    if (!parsed.t || !parsed.s) {
      throw new Error('Invalid offline offer code');
    }
    const slot = this.getOrCreatePeerSlot('offline-peer');
    this.cleanupPeerSlot(slot, false);
    slot.isInitiator = false;
    this.createPeerConnectionForSlot(slot, false);
    const pc = slot.pc;
    if (!pc) throw new Error('Unable to create WebRTC peer connection');

    await pc.setRemoteDescription(new RTCSessionDescription({ type: parsed.t, sdp: parsed.s }));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc, 1500);

    const desc = pc.localDescription ?? answer;
    return btoa(JSON.stringify({ t: desc.type, s: desc.sdp }));
  }

  /** Zero-Internet Hotspot Handshake Step 3: Device 1 applies Answer code -> direct P2P opens */
  async acceptOfflineAnswer(encodedAnswer: string): Promise<void> {
    const parsed = JSON.parse(atob(encodedAnswer.trim())) as { t?: RTCSdpType; s?: string };
    if (!parsed.t || !parsed.s) {
      throw new Error('Invalid offline answer code');
    }
    const slot = this.peers.get('offline-peer');
    if (!slot?.pc) {
      throw new Error('Generate an offline offer on this device first');
    }
    await slot.pc.setRemoteDescription(
      new RTCSessionDescription({ type: parsed.t, sdp: parsed.s })
    );
  }

  getLocalPeerId(): string {
    return this.peerId;
  }

  getConnectedPeers(): ConnectedPeerInfo[] {
    const now = Date.now();
    const list: ConnectedPeerInfo[] = [];
    for (const slot of this.peers.values()) {
      if (slot.ip && this.bannedIps.has(normalizeIp(slot.ip))) continue;
      if (this.bannedPeerIds.has(slot.peerId)) continue;
      const p2pReady = this.isSlotP2PReady(slot);
      const relayReady = slot.seenViaRelay && now - slot.lastSeenAt < RELAY_PEER_TTL_MS;
      if (!p2pReady && !relayReady) continue;
      list.push({
        peerId: slot.peerId,
        friendId: slot.friendId,
        name: slot.name,
        device: slot.device,
        ip: slot.ip,
        transport: p2pReady ? 'p2p' : 'relay',
        connectedAt: slot.connectedAt,
      });
    }
    return list;
  }

  setBannedIps(ips: string[]): void {
    const next = new Set(ips.map((ip) => normalizeIp(ip)).filter(Boolean));
    this.bannedIps = next;

    // Clear bannedPeerIds if their IP is no longer banned
    for (const [peerId, slot] of Array.from(this.peers.entries())) {
      if (slot.ip && next.has(normalizeIp(slot.ip))) {
        this.bannedPeerIds.add(peerId);
        this.cleanupPeerSlot(slot, true);
        this.peers.delete(peerId);
      }
    }

    // If unbanning removed all IPs, also allow previously banned peerIds to reconnect
    if (next.size === 0) {
      this.bannedPeerIds.clear();
    } else {
      // Only keep bannedPeerIds that aren't explicitly unbanned; remove peerIds not tied to a banned IP
      for (const peerId of Array.from(this.bannedPeerIds)) {
        const slot = this.peers.get(peerId);
        if (slot && (!slot.ip || !next.has(normalizeIp(slot.ip)))) {
          this.bannedPeerIds.delete(peerId);
        }
      }
    }

    this.emitStatus();
  }

  unbanIp(ip: string): void {
    const target = normalizeIp(ip);
    this.bannedIps.delete(target);
    // Allow reconnecting peers from this IP immediately
    this.bannedPeerIds.clear();
    this.emitStatus();
  }

  kickPeer(peerId: string, banIp?: string): void {
    if (banIp) {
      const normalized = normalizeIp(banIp);
      if (normalized) {
        this.bannedIps.add(normalized);
      }
      this.bannedPeerIds.add(peerId);
    }

    const slot = this.peers.get(peerId);
    if (slot) {
      if (banIp && slot.ip) {
        this.bannedIps.add(normalizeIp(slot.ip));
      }
      this.cleanupPeerSlot(slot, true);
      this.peers.delete(peerId);
    }

    if (banIp) {
      const normalized = normalizeIp(banIp);
      for (const [id, s] of Array.from(this.peers.entries())) {
        if (s.ip && normalizeIp(s.ip) === normalized) {
          this.bannedPeerIds.add(id);
          this.cleanupPeerSlot(s, true);
          this.peers.delete(id);
        }
      }
    }

    this.emitStatus();
  }

  setLocalProfile(profile: { friendId: string; name?: string; ip?: string }): void {
    this.localProfile = profile;
    if (!this.destroyed) {
      void this.broadcastLocalPeerInfo();
    }
  }

  private async broadcastLocalPeerInfo(targetSlot?: PeerSlot): Promise<void> {
    if (!this.localProfile || this.destroyed) return;
    const msg: NotesAppMessage = {
      type: 'peer-info',
      peerId: this.peerId,
      friendId: this.localProfile.friendId,
      name: this.localProfile.name,
      device: this.deviceType,
      ip: this.localProfile.ip,
    };
    if (targetSlot) {
      await this.sendDirectNotesMessage(targetSlot, msg);
      return;
    }
    await this.sendNotesAppMessage(msg, undefined, true);
  }

  async sendNotesAppMessage(
    message: NotesAppMessage,
    targetPeerId?: string,
    forceRelay = false
  ): Promise<void> {
    if (targetPeerId) {
      const slot = this.peers.get(targetPeerId);
      if (slot?.notesChannel?.readyState === 'open') {
        await this.sendDirectNotesMessage(slot, message);
      }
      return;
    }

    const openP2PSlots = Array.from(this.peers.values()).filter(
      (s) => s.notesChannel?.readyState === 'open'
    );
    const hasRelayOnlyPeers = Array.from(this.peers.values()).some(
      (s) => s.seenViaRelay && s.notesChannel?.readyState !== 'open'
    );

    await Promise.all(
      openP2PSlots.map((slot) => this.sendDirectNotesMessage(slot, message))
    );

    const isSyncableNoteAction =
      message.type === 'note-add' ||
      message.type === 'note-edit' ||
      message.type === 'note-pin' ||
      message.type === 'note-delete' ||
      message.type === 'notes-sync' ||
      message.type === 'room-title' ||
      message.type === 'drive-file-shared' ||
      message.type === 'peer-info' ||
      message.type === 'room-governance' ||
      message.type === 'room-kick' ||
      message.type === 'room-kick-ban' ||
      message.type === 'room-delete-all';

    if (
      forceRelay ||
      (isSyncableNoteAction && (openP2PSlots.length === 0 || hasRelayOnlyPeers))
    ) {
      if (
        !forceRelay &&
        openP2PSlots.length === 0 &&
        this.pendingNotesQueue.length < 100 &&
        message.type !== 'peer-info'
      ) {
        this.pendingNotesQueue.push(message);
      }
      await this.sendNoteOverRelay(message);
    }
  }

  private getOrCreatePeerSlot(remotePeerId: string): PeerSlot {
    let slot = this.peers.get(remotePeerId);
    if (slot) {
      slot.lastSeenAt = Date.now();
      return slot;
    }

    const slotRef: { current: PeerSlot | null } = { current: null };

    const receiver = new FileReceiver(
      () => {
        const s = slotRef.current;
        return s && s.e2eActive ? s.e2eKey : null;
      },
      {
        onStart: (meta) => this.callbacks.onIncomingFileStart(meta, false),
        onProgress: (progress) => this.callbacks.onIncomingFileProgress(progress),
        onComplete: (meta, downloadUrl, speedMbps, blob, verifiedLossless, streamedToDisk) =>
          this.callbacks.onIncomingFileComplete(
            meta,
            downloadUrl,
            speedMbps,
            blob,
            verifiedLossless,
            streamedToDisk,
            false
          ),
        onError: (id, message) => this.callbacks.onIncomingFileError(id, message),
        requestDiskWriter: this.callbacks.requestDiskWriter,
      }
    );

    slot = {
      peerId: remotePeerId,
      pc: null,
      filesChannel: null,
      notesChannel: null,
      isInitiator: false,
      pendingIceCandidates: [],
      e2eKey: null,
      e2eActive: false,
      remoteSupportsCrypto: false,
      handshakeSent: false,
      fileReceiver: receiver,
      seenViaRelay: false,
      lastSeenAt: Date.now(),
      connectedAt: Date.now(),
    };
    slotRef.current = slot;
    this.peers.set(remotePeerId, slot);
    return slot;
  }

  private isSlotP2PReady(slot: PeerSlot): boolean {
    return (
      slot.filesChannel?.readyState === 'open' &&
      slot.notesChannel?.readyState === 'open'
    );
  }

  private emitStatus(): void {
    const now = Date.now();
    let p2pCount = 0;
    let relayCount = 0;
    let connectingCount = 0;
    let anyE2E = false;

    for (const [id, slot] of this.peers.entries()) {
      if (this.isSlotP2PReady(slot)) {
        p2pCount += 1;
        if (slot.e2eActive) anyE2E = true;
      } else if (slot.seenViaRelay && now - slot.lastSeenAt < RELAY_PEER_TTL_MS) {
        relayCount += 1;
      } else if (slot.pc && slot.pc.connectionState !== 'failed' && slot.pc.connectionState !== 'closed') {
        connectingCount += 1;
      } else if (now - slot.lastSeenAt >= RELAY_PEER_TTL_MS && !slot.pc) {
        this.peers.delete(id);
      }
    }

    this.callbacks.onEncryptionChange(anyE2E);
    this.callbacks.onPeersChange?.(this.getConnectedPeers());

    const totalConnected = p2pCount + relayCount;
    if (p2pCount > 0) {
      this.callbacks.onStatusChange('connected', 'p2p', totalConnected);
      return;
    }
    if (relayCount > 0) {
      this.callbacks.onStatusChange('connected', 'relay', totalConnected);
      return;
    }
    if (connectingCount > 0) {
      this.callbacks.onStatusChange('connecting', 'none', 0);
      return;
    }
    this.callbacks.onStatusChange('waiting', 'none', 0);
  }

  private async sendDirectNotesMessage(
    slot: PeerSlot,
    message: NotesAppMessage
  ): Promise<void> {
    if (!slot.notesChannel || slot.notesChannel.readyState !== 'open') return;

    if (slot.e2eActive && slot.e2eKey) {
      const encrypted = await encryptString(slot.e2eKey, JSON.stringify(message));
      const wire: NotesWireMessage = {
        type: 'enc',
        iv: encrypted.iv,
        data: encrypted.data,
      };
      slot.notesChannel.send(JSON.stringify(wire));
      return;
    }

    slot.notesChannel.send(JSON.stringify(message));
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

  private handleVisibilityOrOnline = (): void => {
    if (this.destroyed || document.visibilityState === 'hidden') return;
    if (this.signalingMode !== 'ws' && this.mqttRelay) {
      this.mqttRelay.ensureConnected();
    }
    this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
  };

  private startDiscoveryBeacon(): void {
    if (this.discoveryTimer !== null) return;
    this.discoveryTimer = window.setInterval(() => {
      if (this.destroyed) return;
      this.emitStatus();
      // Keep periodic presence heartbeat so late-joining 3rd/4th devices discover the room
      this.sendSignal({ type: 'join', roomId: this.roomId, peerId: this.peerId });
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
            // Ignore malformed payloads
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

    if (msg.peerId && this.bannedPeerIds.has(msg.peerId)) {
      return;
    }

    if (msg.msgId) {
      if (this.seenMsgIds.has(msg.msgId)) return;
      this.seenMsgIds.add(msg.msgId);
      if (this.seenMsgIds.size > 500) {
        const first = this.seenMsgIds.values().next().value;
        if (first) this.seenMsgIds.delete(first);
      }
    }

    switch (msg.type) {
      case 'note-relay': {
        if (!msg.relayNote) return;
        const senderSlot =
          msg.peerId && msg.peerId !== this.peerId
            ? this.getOrCreatePeerSlot(msg.peerId)
            : null;
        if (senderSlot) {
          if (senderSlot.ip && this.bannedIps.has(normalizeIp(senderSlot.ip))) {
            this.callbacks.onBannedPeerAttempt?.(senderSlot.ip, senderSlot.peerId);
            this.cleanupPeerSlot(senderSlot, true);
            this.peers.delete(senderSlot.peerId);
            return;
          }
          senderSlot.seenViaRelay = true;
          senderSlot.lastSeenAt = Date.now();
          this.emitStatus();
        }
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
            this.dispatchAppMessage(senderSlot, appMessage);
          } else if (msg.relayNote.raw) {
            this.dispatchAppMessage(senderSlot, msg.relayNote.raw);
          }
        } catch {
          // Ignore undecryptable relay note
        }
        break;
      }

      case 'file-relay-meta': {
        if (!msg.relayFileMeta || !msg.peerId || msg.peerId === this.peerId) return;
        const meta = msg.relayFileMeta;
        if (this.incomingRelayFiles.has(meta.id)) return;
        const slot = this.getOrCreatePeerSlot(msg.peerId);
        slot.seenViaRelay = true;
        slot.lastSeenAt = Date.now();
        this.emitStatus();

        this.incomingRelayFiles.set(meta.id, {
          meta,
          chunks: new Map(),
          totalChunks: Math.max(1, meta.totalChunks),
          receivedBytes: 0,
          startedAt: performance.now(),
        });
        this.callbacks.onIncomingFileStart(meta, true);

        if (meta.size === 0) {
          this.incomingRelayFiles.delete(meta.id);
          const blob = new Blob([], { type: meta.mimeType || 'application/octet-stream' });
          const url = URL.createObjectURL(blob);
          this.callbacks.onIncomingFileComplete(meta, url, 0, blob, true, false, true);
        }
        break;
      }

      case 'file-relay-chunk': {
        if (!msg.relayFileChunk || !msg.peerId || msg.peerId === this.peerId) return;
        const chunkEnv = msg.relayFileChunk;
        const state = this.incomingRelayFiles.get(chunkEnv.id);
        if (!state || state.chunks.has(chunkEnv.seq)) return;

        try {
          const roomKey = await this.roomKeyPromise;
          const bytes = await decryptBase64ToBytes(
            roomKey,
            chunkEnv.enc,
            chunkEnv.data,
            chunkEnv.iv
          );
          state.chunks.set(chunkEnv.seq, bytes);
          state.receivedBytes += bytes.byteLength;

          const elapsed = Math.max((performance.now() - state.startedAt) / 1000, 0.001);
          const speedMbps = state.receivedBytes / (1024 * 1024) / elapsed;
          const percent = Math.min(100, (state.receivedBytes / Math.max(state.meta.size, 1)) * 100);

          this.callbacks.onIncomingFileProgress({
            id: state.meta.id,
            percent,
            speedMbps,
            bytesTransferred: Math.min(state.receivedBytes, state.meta.size),
          });

          if (state.chunks.size >= state.totalChunks) {
            const ordered: Uint8Array<ArrayBuffer>[] = [];
            for (let i = 0; i < state.totalChunks; i++) {
              const part = state.chunks.get(i);
              if (part) ordered.push(part);
            }
            this.incomingRelayFiles.delete(state.meta.id);
            const blob = new Blob(ordered, {
              type: state.meta.mimeType || 'application/octet-stream',
            });
            const url = URL.createObjectURL(blob);
            const hash = state.meta.sha256 ? await computeBlobSha256(blob) : undefined;
            const verified = Boolean(state.meta.sha256 && hash && hash === state.meta.sha256);
            this.callbacks.onIncomingFileComplete(
              state.meta,
              url,
              speedMbps,
              blob,
              verified,
              false,
              true
            );
          }
        } catch (err) {
          this.incomingRelayFiles.delete(state.meta.id);
          this.callbacks.onIncomingFileError(
            state.meta.id,
            err instanceof Error ? err.message : 'Relay file decode error'
          );
        }
        break;
      }

      case 'joined': {
        for (const otherPeer of msg.peers ?? []) {
          if (otherPeer !== this.peerId) {
            const slot = this.getOrCreatePeerSlot(otherPeer);
            slot.seenViaRelay = true;
            await this.pairWithPeer(otherPeer);
          }
        }
        this.emitStatus();
        break;
      }

      case 'join': {
        if (!msg.peerId || msg.peerId === this.peerId) return;
        const slot = this.getOrCreatePeerSlot(msg.peerId);
        slot.seenViaRelay = true;
        slot.lastSeenAt = Date.now();
        this.emitStatus();

        if (this.isSlotP2PReady(slot)) return;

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
        const slot = this.getOrCreatePeerSlot(msg.peerId);
        slot.seenViaRelay = true;
        slot.lastSeenAt = Date.now();
        this.emitStatus();
        await this.pairWithPeer(msg.peerId);
        break;
      }

      case 'offer': {
        if (!msg.peerId || !msg.sdp || msg.peerId === this.peerId) return;
        const slot = this.getOrCreatePeerSlot(msg.peerId);
        slot.seenViaRelay = true;
        slot.lastSeenAt = Date.now();

        if (
          slot.pc &&
          (slot.pc.signalingState !== 'stable' ||
            slot.pc.connectionState === 'failed' ||
            slot.pc.connectionState === 'closed')
        ) {
          this.cleanupPeerSlot(slot, false);
        }

        slot.isInitiator = false;
        if (!slot.pc) {
          this.createPeerConnectionForSlot(slot, false);
        }

        const pc = slot.pc;
        if (!pc) return;

        this.emitStatus();
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await this.flushIceCandidates(slot);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        if (this.signalingMode === 'relay') {
          await waitForIceGathering(pc, ICE_GATHER_WAIT_MS);
        }

        if (this.destroyed || slot.pc !== pc) return;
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
        if (!msg.peerId || !msg.sdp) return;
        const slot = this.peers.get(msg.peerId);
        if (!slot?.pc || slot.pc.signalingState !== 'have-local-offer') return;
        await slot.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await this.flushIceCandidates(slot);
        break;
      }

      case 'ice-candidate': {
        if (!msg.peerId || !msg.candidate) return;
        const slot = this.peers.get(msg.peerId);
        if (!slot) return;
        if (slot.pc && slot.pc.remoteDescription) {
          try {
            await slot.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          } catch {
            // Ignore stale candidates
          }
        } else {
          slot.pendingIceCandidates.push(msg.candidate);
        }
        break;
      }

      case 'peer-left':
      case 'leave': {
        if (!msg.peerId) return;
        const slot = this.peers.get(msg.peerId);
        if (slot) {
          this.cleanupPeerSlot(slot, true);
          this.peers.delete(msg.peerId);
          this.emitStatus();
        }
        break;
      }
    }
  }

  private async pairWithPeer(otherPeerId: string): Promise<void> {
    const slot = this.getOrCreatePeerSlot(otherPeerId);
    if (
      slot.pc &&
      slot.pc.connectionState !== 'failed' &&
      slot.pc.connectionState !== 'closed'
    ) {
      return;
    }

    this.cleanupPeerSlot(slot, false);
    const shouldInitiate = this.peerId > otherPeerId;
    slot.isInitiator = shouldInitiate;

    this.createPeerConnectionForSlot(slot, shouldInitiate);
    this.emitStatus();

    if (shouldInitiate && slot.pc) {
      const pc = slot.pc;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      if (this.signalingMode === 'relay') {
        await waitForIceGathering(pc, ICE_GATHER_WAIT_MS);
      }

      if (this.destroyed || slot.pc !== pc) return;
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

  private createPeerConnectionForSlot(slot: PeerSlot, isInitiator: boolean): void {
    const pc = new RTCPeerConnection({
      iceServers: buildIceServers(),
    });

    slot.pc = pc;
    slot.pendingIceCandidates = [];
    slot.e2eKey = null;
    slot.e2eActive = false;
    slot.remoteSupportsCrypto = false;
    slot.handshakeSent = false;

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignal({
          type: 'ice-candidate',
          roomId: this.roomId,
          peerId: this.peerId,
          targetId: slot.peerId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed || slot.pc !== pc) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        this.emitStatus();
      } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        slot.fileReceiver.pauseActiveForResume();
        this.cleanupPeerSlot(slot, false);
        this.emitStatus();
      }
    };

    if (isInitiator) {
      const files = pc.createDataChannel('files', { ordered: true });
      const notes = pc.createDataChannel('notes', { ordered: true });
      this.bindFilesChannel(slot, files);
      this.bindNotesChannel(slot, notes);
    } else {
      pc.ondatachannel = (event) => {
        if (event.channel.label === 'files') {
          this.bindFilesChannel(slot, event.channel);
        } else if (event.channel.label === 'notes') {
          this.bindNotesChannel(slot, event.channel);
        }
      };
    }
  }

  private bindFilesChannel(slot: PeerSlot, channel: RTCDataChannel): void {
    slot.filesChannel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = BUFFERED_LOW_THRESHOLD;

    channel.onopen = () => {
      this.emitStatus();
      // Request byte-offset resume for any interrupted incoming transfers
      const resumables = slot.fileReceiver.getResumableTransfers();
      for (const req of resumables) {
        void this.sendDirectNotesMessage(slot, {
          type: 'file-resume-req',
          id: req.id,
          offset: req.offset,
        });
      }
      void this.drainOutgoingQueue();
    };

    channel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer || event.data instanceof Blob) {
        slot.fileReceiver.enqueueChunk(event.data);
      }
    };

    channel.onclose = () => {
      if (slot.filesChannel === channel) {
        slot.fileReceiver.pauseActiveForResume();
        slot.filesChannel = null;
        this.emitStatus();
      }
    };
  }

  private bindNotesChannel(slot: PeerSlot, channel: RTCDataChannel): void {
    slot.notesChannel = channel;

    channel.onopen = () => {
      this.emitStatus();
      this.startCryptoHandshake(slot);
      void this.flushPendingNotes(slot);
      void this.broadcastLocalPeerInfo(slot);
    };

    channel.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      void this.handleNotesWireMessage(slot, event.data);
    };

    channel.onclose = () => {
      if (slot.notesChannel === channel) {
        slot.notesChannel = null;
        this.emitStatus();
      }
    };
  }

  private async flushPendingNotes(slot: PeerSlot): Promise<void> {
    if (!slot.notesChannel || slot.notesChannel.readyState !== 'open') return;
    const queued = this.pendingNotesQueue.splice(0);
    for (const msg of queued) {
      await this.sendDirectNotesMessage(slot, msg);
    }
  }

  private startCryptoHandshake(slot: PeerSlot): void {
    if (slot.handshakeSent || !slot.notesChannel || slot.notesChannel.readyState !== 'open') {
      return;
    }
    slot.handshakeSent = true;
    const hello: NotesWireMessage = {
      type: 'hello',
      supportsCrypto: isCryptoSupported(),
    };
    slot.notesChannel.send(JSON.stringify(hello));
  }

  private async handleNotesWireMessage(slot: PeerSlot, raw: string): Promise<void> {
    let msg: NotesWireMessage;
    try {
      msg = JSON.parse(raw) as NotesWireMessage;
    } catch {
      return;
    }

    if (msg.type === 'hello') {
      slot.remoteSupportsCrypto = msg.supportsCrypto;
      if (
        slot.isInitiator &&
        slot.remoteSupportsCrypto &&
        isCryptoSupported() &&
        !slot.e2eKey &&
        slot.notesChannel?.readyState === 'open'
      ) {
        const key = await generateEphemeralKey();
        slot.e2eKey = key;
        const exported = await exportKeyBase64(key);
        const keyMsg: NotesWireMessage = { type: 'e2e-key', key: exported };
        slot.notesChannel.send(JSON.stringify(keyMsg));
      }
      return;
    }

    if (msg.type === 'e2e-key') {
      if (!isCryptoSupported()) return;
      try {
        slot.e2eKey = await importKeyBase64(msg.key);
        slot.e2eActive = true;
        this.emitStatus();
        if (slot.notesChannel?.readyState === 'open') {
          const ack: NotesWireMessage = { type: 'e2e-ready' };
          slot.notesChannel.send(JSON.stringify(ack));
        }
      } catch {
        slot.e2eKey = null;
        slot.e2eActive = false;
      }
      return;
    }

    if (msg.type === 'e2e-ready') {
      if (slot.e2eKey) {
        slot.e2eActive = true;
        this.emitStatus();
      }
      return;
    }

    if (msg.type === 'enc') {
      if (!slot.e2eKey) return;
      try {
        const plaintext = await decryptString(slot.e2eKey, msg.iv, msg.data);
        const appMessage = JSON.parse(plaintext) as NotesAppMessage;
        this.dispatchAppMessage(slot, appMessage);
      } catch {
        // Ignore undecryptable payload
      }
      return;
    }

    this.dispatchAppMessage(slot, msg);
  }

  private dispatchAppMessage(slot: PeerSlot | null, message: NotesAppMessage): void {
    if (message.type === 'peer-info') {
      if (message.peerId === this.peerId) return;
      const normalizedIp = message.ip ? normalizeIp(message.ip) : undefined;
      if (normalizedIp && this.bannedIps.has(normalizedIp)) {
        this.bannedPeerIds.add(message.peerId);
        const existing = slot ?? this.peers.get(message.peerId);
        if (existing) {
          this.cleanupPeerSlot(existing, true);
          this.peers.delete(existing.peerId);
        }
        this.emitStatus();
        this.callbacks.onBannedPeerAttempt?.(normalizedIp, message.peerId);
        return;
      }

      const targetSlot = slot ?? this.getOrCreatePeerSlot(message.peerId);
      targetSlot.friendId = message.friendId;
      targetSlot.name = message.name;
      targetSlot.device = message.device;
      targetSlot.ip = normalizedIp;
      targetSlot.lastSeenAt = Date.now();
      this.emitStatus();
      return;
    }

    if (slot?.ip && this.bannedIps.has(normalizeIp(slot.ip))) {
      this.cleanupPeerSlot(slot, true);
      this.peers.delete(slot.peerId);
      this.emitStatus();
      return;
    }

    if (message.type === 'file-meta') {
      slot?.fileReceiver.enqueueMeta(message.meta);
      return;
    }
    if (message.type === 'file-complete') {
      return;
    }
    if (message.type === 'file-resume-req' && slot) {
      const file = this.sentFilesById.get(message.id);
      if (file) {
        this.outgoingQueue.unshift({
          id: message.id,
          file,
          startOffset: message.offset,
          targetPeerId: slot.peerId,
        });
        void this.drainOutgoingQueue();
      }
      return;
    }
    this.callbacks.onNotesMessage(message);
  }

  private async sendFileViaEncryptedRelay(id: string, file: File): Promise<void> {
    const roomKey = await this.roomKeyPromise;
    const totalChunks = Math.max(1, Math.ceil(file.size / RELAY_CHUNK_BYTES));
    const sha256 = await computeBlobSha256(file);

    const meta: FileMetaPayload = {
      id,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      totalChunks,
      device: this.deviceType,
      senderName: getCustomDisplayName(),
      sha256,
    };

    this.sendSignal({
      type: 'file-relay-meta',
      roomId: this.roomId,
      peerId: this.peerId,
      relayFileMeta: meta,
    });

    const startedAt = performance.now();
    let offset = 0;
    let seq = 0;

    while (offset < file.size) {
      if (this.destroyed) throw new Error('Disconnected');
      const end = Math.min(offset + RELAY_CHUNK_BYTES, file.size);
      const slice = await file.slice(offset, end).arrayBuffer();
      const packed = await encryptBytesToBase64(roomKey, slice);

      this.sendSignal({
        type: 'file-relay-chunk',
        roomId: this.roomId,
        peerId: this.peerId,
        relayFileChunk: {
          id,
          seq,
          total: totalChunks,
          enc: packed.enc,
          iv: packed.iv,
          data: packed.data,
        },
      });

      offset = end;
      seq += 1;

      const elapsed = Math.max((performance.now() - startedAt) / 1000, 0.001);
      this.callbacks.onOutgoingFileProgress({
        id,
        percent: file.size > 0 ? Math.min(100, (offset / file.size) * 100) : 100,
        speedMbps: offset / (1024 * 1024) / elapsed,
        bytesTransferred: offset,
      });

      // Gentle pacing for MQTT WSS relay frames
      await new Promise((r) => window.setTimeout(r, 25));
    }

    if (file.size === 0) {
      this.callbacks.onOutgoingFileProgress({
        id,
        percent: 100,
        speedMbps: 0,
        bytesTransferred: 0,
      });
    }
  }

  private async drainOutgoingQueue(): Promise<void> {
    if (this.isSendingFiles) return;

    const openP2PSlots = Array.from(this.peers.values()).filter(
      (s) => s.filesChannel?.readyState === 'open'
    );
    const hasRelayOnlyPeers = Array.from(this.peers.values()).some(
      (s) => s.seenViaRelay && s.filesChannel?.readyState !== 'open'
    );

    if (openP2PSlots.length === 0 && !hasRelayOnlyPeers) return;

    this.isSendingFiles = true;
    try {
      while (this.outgoingQueue.length > 0) {
        const item = this.outgoingQueue[0];
        if (!item) break;

        const targetSlots = item.targetPeerId
          ? openP2PSlots.filter((s) => s.peerId === item.targetPeerId)
          : Array.from(this.peers.values()).filter(
              (s) => s.filesChannel?.readyState === 'open'
            );

        if (targetSlots.length > 0) {
          this.outgoingQueue.shift();
          try {
            // Broadcast simultaneously to all direct P2P peers in the room
            const senderName = getCustomDisplayName();
            await Promise.all(
              targetSlots.map((slot) =>
                sendFileOverChannel({
                  id: item.id,
                  file: item.file,
                  device: this.deviceType,
                  senderName,
                  startOffset: item.startOffset ?? 0,
                  filesChannel: slot.filesChannel!,
                  sendControl: (message) => this.sendDirectNotesMessage(slot, message),
                  getKey: () => (slot.e2eActive ? slot.e2eKey : null),
                  onProgress: (progress) => this.callbacks.onOutgoingFileProgress(progress),
                })
              )
            );
            this.callbacks.onOutgoingFileComplete(item.id, false);
          } catch (err) {
            const errorMessage = err instanceof Error ? err.message : 'Transfer failed';
            this.callbacks.onOutgoingFileError(item.id, errorMessage);
          }
          continue;
        }

        // Strict carrier NAT fallback: encrypted MQTT-WSS relay for files <= 2 MB
        if (hasRelayOnlyPeers && item.file.size <= RELAY_FILE_MAX_BYTES) {
          this.outgoingQueue.shift();
          try {
            await this.sendFileViaEncryptedRelay(item.id, item.file);
            this.callbacks.onOutgoingFileComplete(item.id, true);
          } catch (err) {
            this.callbacks.onOutgoingFileError(
              item.id,
              err instanceof Error ? err.message : 'Relay transfer failed'
            );
          }
          continue;
        }

        // Large file (> 2 MB) waiting for direct P2P channel to open
        break;
      }
    } finally {
      this.isSendingFiles = false;
    }
  }

  private async flushIceCandidates(slot: PeerSlot): Promise<void> {
    if (!slot.pc || !slot.pc.remoteDescription) return;
    const queued = slot.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      try {
        await slot.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale candidates
      }
    }
  }

  private cleanupPeerSlot(slot: PeerSlot, resetReceiver: boolean): void {
    slot.pendingIceCandidates = [];
    slot.e2eKey = null;
    slot.e2eActive = false;
    slot.remoteSupportsCrypto = false;
    slot.handshakeSent = false;

    if (slot.filesChannel) {
      slot.filesChannel.onopen = null;
      slot.filesChannel.onmessage = null;
      slot.filesChannel.onclose = null;
      slot.filesChannel.close();
      slot.filesChannel = null;
    }

    if (slot.notesChannel) {
      slot.notesChannel.onopen = null;
      slot.notesChannel.onmessage = null;
      slot.notesChannel.onclose = null;
      slot.notesChannel.close();
      slot.notesChannel = null;
    }

    if (slot.pc) {
      slot.pc.onicecandidate = null;
      slot.pc.onconnectionstatechange = null;
      slot.pc.ondatachannel = null;
      slot.pc.close();
      slot.pc = null;
    }

    if (resetReceiver) {
      slot.fileReceiver.reset();
    }
  }
}
