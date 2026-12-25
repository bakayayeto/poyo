import type { DeviceType, FileMetaPayload, NotesAppMessage } from '../types';
import { computeBlobSha256, packBinaryChunk, unpackBinaryChunk } from './crypto';

export const CHUNK_SIZE = 64 * 1024; // 64 KB
export const BUFFERED_LOW_THRESHOLD = 262_144; // 256 KB
const MAX_BUFFERED_AMOUNT = 524_288; // 512 KB backpressure ceiling
const PROGRESS_EMIT_INTERVAL_MS = 75;

export interface TransferProgress {
  id: string;
  percent: number;
  speedMbps: number;
  bytesTransferred: number;
}

function waitForBufferedAmountLow(channel: RTCDataChannel): Promise<void> {
  if (channel.readyState !== 'open') {
    return Promise.reject(new Error('File data channel closed'));
  }
  if (channel.bufferedAmount <= BUFFERED_LOW_THRESHOLD) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      channel.removeEventListener('bufferedamountlow', onLow);
      channel.removeEventListener('close', onClosed);
      channel.removeEventListener('error', onClosed);
    };

    const onLow = () => {
      cleanup();
      resolve();
    };

    const onClosed = () => {
      cleanup();
      reject(new Error('File data channel interrupted'));
    };

    channel.addEventListener('bufferedamountlow', onLow);
    channel.addEventListener('close', onClosed);
    channel.addEventListener('error', onClosed);
  });
}

export async function sendFileOverChannel(params: {
  id: string;
  file: File;
  device: DeviceType;
  filesChannel: RTCDataChannel;
  sendControl: (message: NotesAppMessage) => Promise<void>;
  getKey: () => CryptoKey | null;
  onProgress: (progress: TransferProgress) => void;
}): Promise<void> {
  const { id, file, device, filesChannel, sendControl, getKey, onProgress } = params;

  if (filesChannel.readyState !== 'open') {
    throw new Error('Peer file channel is not open');
  }

  const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
  const sha256 = await computeBlobSha256(file);
  const meta: FileMetaPayload = {
    id,
    name: file.name,
    size: file.size,
    mimeType: file.type || 'application/octet-stream',
    totalChunks,
    device,
    sha256,
  };

  await sendControl({ type: 'file-meta', meta });

  const startedAt = performance.now();
  let offset = 0;
  let lastEmit = startedAt;

  while (offset < file.size) {
    if (filesChannel.readyState !== 'open') {
      throw new Error('Connection closed during transfer');
    }

    if (filesChannel.bufferedAmount >= MAX_BUFFERED_AMOUNT) {
      await waitForBufferedAmountLow(filesChannel);
    }

    const end = Math.min(offset + CHUNK_SIZE, file.size);
    const sliceBuffer = await file.slice(offset, end).arrayBuffer();
    const packet = await packBinaryChunk(sliceBuffer, getKey());

    filesChannel.send(packet);
    offset = end;

    const now = performance.now();
    if (now - lastEmit >= PROGRESS_EMIT_INTERVAL_MS || offset === file.size) {
      const elapsedSeconds = Math.max((now - startedAt) / 1000, 0.001);
      const speedMbps = offset / (1024 * 1024) / elapsedSeconds;
      const percent = file.size > 0 ? Math.min(100, (offset / file.size) * 100) : 100;

      onProgress({
        id,
        percent,
        speedMbps,
        bytesTransferred: offset,
      });
      lastEmit = now;
    }
  }

  if (file.size === 0) {
    onProgress({
      id,
      percent: 100,
      speedMbps: 0,
      bytesTransferred: 0,
    });
  }

  await sendControl({ type: 'file-complete', id });
}

interface IncomingState {
  meta: FileMetaPayload;
  chunks: Uint8Array<ArrayBuffer>[];
  receivedBytes: number;
  startedAt: number;
  lastEmit: number;
}

export interface FileReceiverCallbacks {
  onStart: (meta: FileMetaPayload) => void;
  onProgress: (progress: TransferProgress) => void;
  onComplete: (
    meta: FileMetaPayload,
    downloadUrl: string,
    speedMbps: number,
    blob: Blob,
    verifiedLossless: boolean
  ) => void;
  onError: (id: string, message: string) => void;
}

export class FileReceiver {
  private pending: IncomingState[] = [];
  private active: IncomingState | null = null;
  private processingQueue: Promise<void> = Promise.resolve();
  private readonly getKey: () => CryptoKey | null;
  private readonly callbacks: FileReceiverCallbacks;

  constructor(getKey: () => CryptoKey | null, callbacks: FileReceiverCallbacks) {
    this.getKey = getKey;
    this.callbacks = callbacks;
  }

  enqueueMeta(meta: FileMetaPayload): void {
    this.processingQueue = this.processingQueue.then(() => {
      const state: IncomingState = {
        meta,
        chunks: [],
        receivedBytes: 0,
        startedAt: performance.now(),
        lastEmit: performance.now(),
      };

      this.callbacks.onStart(meta);

      if (meta.size === 0) {
        const blob = new Blob([], { type: meta.mimeType || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        this.callbacks.onComplete(meta, url, 0, blob, true);
        return;
      }

      if (!this.active) {
        this.active = state;
      } else {
        this.pending.push(state);
      }
    });
  }

  enqueueChunk(data: ArrayBuffer | Blob): void {
    this.processingQueue = this.processingQueue.then(async () => {
      const current = this.active;
      if (!current) return;

      try {
        const packet = data instanceof ArrayBuffer ? data : await data.arrayBuffer();
        const plainChunk = await unpackBinaryChunk(packet, this.getKey());
        current.chunks.push(plainChunk);
        current.receivedBytes += plainChunk.byteLength;

        const now = performance.now();
        const elapsedSeconds = Math.max((now - current.startedAt) / 1000, 0.001);
        const speedMbps = current.receivedBytes / (1024 * 1024) / elapsedSeconds;

        if (
          now - current.lastEmit >= PROGRESS_EMIT_INTERVAL_MS ||
          current.receivedBytes >= current.meta.size
        ) {
          const percent = Math.min(100, (current.receivedBytes / current.meta.size) * 100);
          this.callbacks.onProgress({
            id: current.meta.id,
            percent,
            speedMbps,
            bytesTransferred: Math.min(current.receivedBytes, current.meta.size),
          });
          current.lastEmit = now;
        }

        if (current.receivedBytes >= current.meta.size) {
          const blob = new Blob(current.chunks, {
            type: current.meta.mimeType || 'application/octet-stream',
          });
          current.chunks.length = 0;
          const url = URL.createObjectURL(blob);
          const receivedHash = current.meta.sha256
            ? await computeBlobSha256(blob)
            : undefined;
          const verifiedLossless = Boolean(
            current.meta.sha256 && receivedHash && receivedHash === current.meta.sha256
          );
          this.active = this.pending.shift() ?? null;
          this.callbacks.onComplete(
            current.meta,
            url,
            speedMbps,
            blob,
            verifiedLossless
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to decode file chunk';
        this.callbacks.onError(current.meta.id, message);
        this.active = this.pending.shift() ?? null;
      }
    });
  }

  reset(): void {
    this.pending = [];
    this.active = null;
    this.processingQueue = Promise.resolve();
  }
}
