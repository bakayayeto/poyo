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

export interface FileWritableHandle {
  write: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
  close: () => Promise<void>;
  abort?: () => Promise<void>;
}

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<{
    createWritable: () => Promise<FileWritableHandle>;
  }>;
}

export function isFileSystemSaveSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as SaveFilePickerWindow).showSaveFilePicker === 'function'
  );
}

export async function promptDiskWritable(
  suggestedName: string
): Promise<FileWritableHandle | null> {
  const win = window as SaveFilePickerWindow;
  if (!win.showSaveFilePicker) return null;
  try {
    const handle = await win.showSaveFilePicker({ suggestedName });
    return await handle.createWritable();
  } catch {
    return null;
  }
}

export async function saveBlobToDiskWithPicker(
  blob: Blob,
  suggestedName: string
): Promise<boolean> {
  const writable = await promptDiskWritable(suggestedName);
  if (!writable) return false;
  try {
    const reader = blob.stream().getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const copy = new Uint8Array(new ArrayBuffer(value.byteLength));
        copy.set(value);
        await writable.write(copy);
      }
    }
    await writable.close();
    return true;
  } catch {
    try {
      await writable.abort?.();
    } catch {
      // Ignore abort errors
    }
    return false;
  }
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
  senderName?: string;
  startOffset?: number;
  filesChannel: RTCDataChannel;
  sendControl: (message: NotesAppMessage) => Promise<void>;
  getKey: () => CryptoKey | null;
  onProgress: (progress: TransferProgress) => void;
}): Promise<void> {
  const {
    id,
    file,
    device,
    senderName,
    startOffset = 0,
    filesChannel,
    sendControl,
    getKey,
    onProgress,
  } = params;

  if (filesChannel.readyState !== 'open') {
    throw new Error('Peer file channel is not open');
  }

  const safeOffset = Math.max(0, Math.min(startOffset, file.size));
  const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
  const sha256 = await computeBlobSha256(file);
  const meta: FileMetaPayload = {
    id,
    name: file.name,
    size: file.size,
    mimeType: file.type || 'application/octet-stream',
    totalChunks,
    startOffset: safeOffset,
    device,
    senderName,
    sha256,
  };

  await sendControl({ type: 'file-meta', meta });

  const startedAt = performance.now();
  let offset = safeOffset;
  let bytesSentThisRun = 0;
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
    bytesSentThisRun += end - offset;
    offset = end;

    const now = performance.now();
    if (now - lastEmit >= PROGRESS_EMIT_INTERVAL_MS || offset === file.size) {
      const elapsedSeconds = Math.max((now - startedAt) / 1000, 0.001);
      const speedMbps = bytesSentThisRun / (1024 * 1024) / elapsedSeconds;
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
  diskWriter: FileWritableHandle | null;
  receivedBytes: number;
  startedAt: number;
  bytesThisRun: number;
  lastEmit: number;
}

export interface FileReceiverCallbacks {
  onStart: (meta: FileMetaPayload) => void;
  onProgress: (progress: TransferProgress) => void;
  onComplete: (
    meta: FileMetaPayload,
    downloadUrl: string | undefined,
    speedMbps: number,
    blob: Blob | undefined,
    verifiedLossless: boolean,
    streamedToDisk: boolean
  ) => void;
  onError: (id: string, message: string) => void;
  requestDiskWriter?: (meta: FileMetaPayload) => Promise<FileWritableHandle | null>;
}

export class FileReceiver {
  private pending: IncomingState[] = [];
  private active: IncomingState | null = null;
  private pausedById = new Map<string, IncomingState>();
  private processingQueue: Promise<void> = Promise.resolve();
  private readonly getKey: () => CryptoKey | null;
  private readonly callbacks: FileReceiverCallbacks;

  constructor(getKey: () => CryptoKey | null, callbacks: FileReceiverCallbacks) {
    this.getKey = getKey;
    this.callbacks = callbacks;
  }

  /** Returns any incomplete transfer that can be resumed after reconnect */
  getResumableTransfers(): Array<{ id: string; offset: number }> {
    const out: Array<{ id: string; offset: number }> = [];
    if (this.active && this.active.receivedBytes < this.active.meta.size) {
      out.push({ id: this.active.meta.id, offset: this.active.receivedBytes });
    }
    for (const [id, st] of this.pausedById.entries()) {
      if (st.receivedBytes < st.meta.size) {
        out.push({ id, offset: st.receivedBytes });
      }
    }
    return out;
  }

  /** Preserve active transfer state when channel drops so reconnect can resume from byte offset */
  pauseActiveForResume(): void {
    if (this.active && this.active.receivedBytes < this.active.meta.size) {
      this.pausedById.set(this.active.meta.id, this.active);
      this.active = null;
    }
  }

  enqueueMeta(meta: FileMetaPayload): void {
    this.processingQueue = this.processingQueue.then(async () => {
      // Check if resuming a previously paused transfer from byte offset
      const resumed = this.pausedById.get(meta.id);
      if (resumed && (meta.startOffset ?? 0) === resumed.receivedBytes) {
        this.pausedById.delete(meta.id);
        resumed.startedAt = performance.now();
        resumed.bytesThisRun = 0;
        resumed.lastEmit = performance.now();
        if (!this.active) {
          this.active = resumed;
        } else {
          this.pending.unshift(resumed);
        }
        return;
      }

      let diskWriter: FileWritableHandle | null = null;
      if (this.callbacks.requestDiskWriter && meta.size > 0) {
        try {
          diskWriter = await this.callbacks.requestDiskWriter(meta);
        } catch {
          diskWriter = null;
        }
      }

      const state: IncomingState = {
        meta,
        chunks: [],
        diskWriter,
        receivedBytes: 0,
        startedAt: performance.now(),
        bytesThisRun: 0,
        lastEmit: performance.now(),
      };

      this.callbacks.onStart(meta);

      if (meta.size === 0) {
        const blob = new Blob([], { type: meta.mimeType || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        this.callbacks.onComplete(meta, url, 0, blob, true, false);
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

        if (current.diskWriter) {
          await current.diskWriter.write(plainChunk);
        } else {
          current.chunks.push(plainChunk);
        }

        current.receivedBytes += plainChunk.byteLength;
        current.bytesThisRun += plainChunk.byteLength;

        const now = performance.now();
        const elapsedSeconds = Math.max((now - current.startedAt) / 1000, 0.001);
        const speedMbps = current.bytesThisRun / (1024 * 1024) / elapsedSeconds;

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
          this.active = this.pending.shift() ?? null;

          if (current.diskWriter) {
            await current.diskWriter.close();
            this.callbacks.onComplete(
              current.meta,
              undefined,
              speedMbps,
              undefined,
              false,
              true
            );
            return;
          }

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
          this.callbacks.onComplete(
            current.meta,
            url,
            speedMbps,
            blob,
            verifiedLossless,
            false
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to decode file chunk';
        if (current.diskWriter) {
          try {
            await current.diskWriter.abort?.();
          } catch {
            // Ignore abort errors
          }
        }
        this.callbacks.onError(current.meta.id, message);
        this.active = this.pending.shift() ?? null;
      }
    });
  }

  reset(): void {
    this.pending = [];
    this.active = null;
    this.pausedById.clear();
    this.processingQueue = Promise.resolve();
  }
}
