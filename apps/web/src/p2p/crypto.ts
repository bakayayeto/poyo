const IV_LENGTH = 12;
const FLAG_RAW = 0x00;
const FLAG_AES_GCM = 0x01;

export function isCryptoSupported(): boolean {
  return typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.subtle !== 'undefined';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function generateEphemeralKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

export async function computeBlobSha256(blob: Blob): Promise<string | undefined> {
  // Hash files up to 100 MB in-memory to verify bit-for-bit lossless integrity quickly
  if (!isCryptoSupported() || blob.size > 100 * 1024 * 1024) return undefined;
  try {
    const buffer = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return undefined;
  }
}

export async function deriveRoomKey(roomId: string): Promise<CryptoKey | null> {
  if (!isCryptoSupported()) return null;
  const seed = new TextEncoder().encode(`poyo-room-e2e-v1::${roomId.trim().toUpperCase()}`);
  const digest = await crypto.subtle.digest('SHA-256', seed);
  return crypto.subtle.importKey(
    'raw',
    digest,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function exportKeyBase64(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key);
  return bytesToBase64(new Uint8Array(raw));
}

export async function importKeyBase64(base64: string): Promise<CryptoKey> {
  const raw = base64ToBytes(base64);
  return crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptString(
  key: CryptoKey,
  plaintext: string
): Promise<{ iv: string; data: string }> {
  const ivBuffer = new ArrayBuffer(IV_LENGTH);
  const iv = new Uint8Array(ivBuffer);
  crypto.getRandomValues(iv);

  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded
  );

  return {
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

export async function decryptString(
  key: CryptoKey,
  ivBase64: string,
  dataBase64: string
): Promise<string> {
  const iv = base64ToBytes(ivBase64);
  const cipherBytes = base64ToBytes(dataBase64);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    cipherBytes
  );
  return new TextDecoder().decode(plainBuffer);
}

export async function encryptBytesToBase64(
  key: CryptoKey | null,
  chunk: ArrayBuffer
): Promise<{ enc: boolean; iv?: string; data: string }> {
  if (!key) {
    return { enc: false, data: bytesToBase64(new Uint8Array(chunk)) };
  }
  const ivBuffer = new ArrayBuffer(IV_LENGTH);
  const iv = new Uint8Array(ivBuffer);
  crypto.getRandomValues(iv);
  const cipherBuffer = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, chunk);
  return {
    enc: true,
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

export async function decryptBase64ToBytes(
  key: CryptoKey | null,
  enc: boolean,
  dataBase64: string,
  ivBase64?: string
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = base64ToBytes(dataBase64);
  if (!enc) return bytes;
  if (!key || !ivBase64) {
    throw new Error('Encrypted relay chunk missing key or IV');
  }
  const iv = base64ToBytes(ivBase64);
  const plainBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes);
  return new Uint8Array(plainBuffer);
}

export async function packBinaryChunk(
  chunk: ArrayBuffer,
  key: CryptoKey | null
): Promise<ArrayBuffer> {
  if (!key) {
    const out = new Uint8Array(1 + chunk.byteLength);
    out[0] = FLAG_RAW;
    out.set(new Uint8Array(chunk), 1);
    return out.buffer;
  }

  const ivBuffer = new ArrayBuffer(IV_LENGTH);
  const iv = new Uint8Array(ivBuffer);
  crypto.getRandomValues(iv);

  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    chunk
  );

  const cipherBytes = new Uint8Array(cipherBuffer);
  const out = new Uint8Array(1 + IV_LENGTH + cipherBytes.byteLength);
  out[0] = FLAG_AES_GCM;
  out.set(iv, 1);
  out.set(cipherBytes, 1 + IV_LENGTH);
  return out.buffer;
}

export async function unpackBinaryChunk(
  packet: ArrayBuffer,
  key: CryptoKey | null
): Promise<Uint8Array<ArrayBuffer>> {
  const view = new Uint8Array(packet);
  if (view.byteLength === 0) {
    return new Uint8Array(new ArrayBuffer(0));
  }

  const flag = view[0];
  if (flag === FLAG_RAW) {
    const plainBuffer = packet.slice(1);
    return new Uint8Array(plainBuffer);
  }

  if (flag === FLAG_AES_GCM) {
    if (!key) {
      throw new Error('Encrypted chunk received without active key');
    }
    const iv = new Uint8Array(packet.slice(1, 1 + IV_LENGTH));
    const ciphertext = packet.slice(1 + IV_LENGTH);
    const plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    );
    return new Uint8Array(plainBuffer);
  }

  throw new Error(`Unknown chunk framing flag: ${flag}`);
}
