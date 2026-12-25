export type PeerStatus = 'waiting' | 'connecting' | 'connected';

export type ConnectionTransport = 'none' | 'relay' | 'p2p';

export type SignalingMode = 'ws' | 'relay' | 'local';

export type DeviceType = 'mobile' | 'desktop';

export type TransferDirection = 'out' | 'in';

export type TransferStatus = 'queued' | 'transferring' | 'complete' | 'error';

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
  sha256?: string;
  verifiedLossless?: boolean;
  downloadUrl?: string;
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
  device?: DeviceType;
  sha256?: string;
}

export type NotesAppMessage =
  | { type: 'note-add'; note: NoteRecord }
  | { type: 'note-edit'; id: string; text: string; updatedAt: number }
  | { type: 'note-pin'; id: string; pinned: boolean }
  | { type: 'note-delete'; id: string }
  | { type: 'notes-sync'; notes: NoteRecord[]; roomTitle?: string }
  | { type: 'room-title'; title: string }
  | { type: 'file-meta'; meta: FileMetaPayload }
  | { type: 'file-complete'; id: string };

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
    | 'note-relay';
  msgId?: string;
  roomId: string;
  peerId?: string;
  targetId?: string;
  peers?: string[];
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  relayNote?: RelayNoteEnvelope;
}
