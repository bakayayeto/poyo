export type PeerStatus = 'waiting' | 'connecting' | 'connected';

export type ConnectionTransport = 'none' | 'relay' | 'p2p';

export type SignalingMode = 'ws' | 'relay' | 'local';

export type DeviceType = 'mobile' | 'desktop';

export type TransferDirection = 'out' | 'in';

export type TransferStatus = 'queued' | 'transferring' | 'paused' | 'complete' | 'error';

export interface FileTransferItem {
  id: string;
  index: number;
  name: string;
  size: number;
  mimeType: string;
  direction: TransferDirection;
  status: TransferStatus;
  percent: number;
  bytesTransferred: number;
  speedMbps: number;
  device?: DeviceType;
  senderName?: string;
  sha256?: string;
  verifiedLossless?: boolean;
  streamedToDisk?: boolean;
  viaRelay?: boolean;
  downloadUrl?: string;
  /** Display-only decoded preview URL (e.g. for .HEIC on Chrome/Edge) while downloadUrl stays 100% original */
  previewUrl?: string;
  driveFileId?: string;
  driveSyncState?: 'saving' | 'saved' | 'remote' | 'loading';
  error?: string;
}

export interface NoteRecord {
  id: string;
  text: string;
  createdAt: number;
  updatedAt?: number;
  pinned: boolean;
  device?: DeviceType;
  senderName?: string;
  parentId?: string;
  replyToAuthor?: string;
  deletedForEveryone?: boolean;
  deletedBy?: string;
  deletedAt?: number;
}

export interface NoteItem extends NoteRecord {
  sender: 'you' | 'peer';
}

export interface FileMetaPayload {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  totalChunks: number;
  startOffset?: number;
  device?: DeviceType;
  senderName?: string;
  sha256?: string;
}

export interface DriveSharedFilePayload {
  id: string;
  driveFileId: string;
  name: string;
  size: number;
  mimeType: string;
  device?: DeviceType;
  senderName?: string;
}

export interface BannedIpEntry {
  ip: string;
  peerName?: string;
  device?: DeviceType;
  bannedAt: number;
}

export interface RoomGovernance {
  roomCode: string;
  ownerId: string;
  ownerName?: string;
  createdAt: number;
  bannedIps: BannedIpEntry[];
}

export interface ConnectedPeerInfo {
  peerId: string;
  friendId?: string;
  name?: string;
  device?: DeviceType;
  ip?: string;
  transport: 'p2p' | 'relay';
  connectedAt: number;
}

export type NotesAppMessage =
  | { type: 'note-add'; note: NoteRecord }
  | { type: 'note-edit'; id: string; text: string; updatedAt: number }
  | { type: 'note-pin'; id: string; pinned: boolean }
  | { type: 'note-delete'; id: string; deletedBy?: string; deletedAt?: number }
  | { type: 'notes-sync'; notes: NoteRecord[]; roomTitle?: string }
  | { type: 'room-title'; title: string }
  | { type: 'drive-file-shared'; file: DriveSharedFilePayload }
  | { type: 'file-meta'; meta: FileMetaPayload }
  | { type: 'file-resume-req'; id: string; offset: number }
  | { type: 'file-complete'; id: string }
  | {
      type: 'peer-info';
      peerId: string;
      friendId: string;
      name?: string;
      device: DeviceType;
      ip?: string;
    }
  | { type: 'room-governance'; governance: RoomGovernance }
  | {
      type: 'room-kick';
      ownerId: string;
      targetPeerId: string;
      targetIp?: string;
      kickedBy?: string;
    }
  | {
      type: 'room-kick-ban';
      ownerId: string;
      targetPeerId?: string;
      targetIp: string;
      bannedBy?: string;
    }
  | {
      type: 'room-delete-all';
      ownerId: string;
      deletedBy?: string;
      deletedAt: number;
    };

export type NotesWireMessage =
  | { type: 'hello'; supportsCrypto: boolean }
  | { type: 'e2e-key'; key: string }
  | { type: 'e2e-ready' }
  | { type: 'enc'; iv: string; data: string }
  | NotesAppMessage;

export interface RelayNoteEnvelope {
  enc: boolean;
  iv?: string;
  data?: string;
  raw?: NotesAppMessage;
}

export interface RelayFileChunkEnvelope {
  id: string;
  seq: number;
  total: number;
  enc: boolean;
  iv?: string;
  data: string; // base64 encrypted or raw chunk bytes
}

export interface SignalingMessage {
  type:
    | 'join'
    | 'joined'
    | 'peer-joined'
    | 'peer-left'
    | 'offer'
    | 'answer'
    | 'ice-candidate'
    | 'leave'
    | 'note-relay'
    | 'file-relay-meta'
    | 'file-relay-chunk';
  msgId?: string;
  roomId: string;
  peerId?: string;
  targetId?: string;
  peers?: string[];
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  relayNote?: RelayNoteEnvelope;
  relayFileMeta?: FileMetaPayload;
  relayFileChunk?: RelayFileChunkEnvelope;
}
