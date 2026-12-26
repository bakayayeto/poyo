/**
 * Live Photo, HEIC, & Motion Photo utilities:
 * 1. Detects & extracts embedded MP4 motion clips inside BOTH:
 *    - Android Motion Photo JPEGs (Pixel `PXL_*.MP.jpg`, Samsung Motion Photos)
 *    - Single-file HEIC/HEIF Motion Photos (Samsung/Android HEIF containers with an appended MP4 `ftyp` box)
 * 2. Pairs Apple iOS Live Photos (`IMG_0421.HEIC`/`.JPG` + `IMG_0421.MOV`) and
 *    poyo Live Camera captures (`live-HHMMSS.jpg` + `live-HHMMSS.webm`/`.mp4`).
 * 3. Lazy-decodes display-only previews for `.HEIC`/`.HEIF` on Chrome/Edge/Firefox via `heic-to`
 *    while keeping the transferred, archived, and downloaded `.HEIC` file 100% untouched.
 */

export function getFileStem(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return (dot > 0 ? filename.slice(0, dot) : filename).toLowerCase().trim();
}

export function isHeicFile(mime: string, name: string): boolean {
  const m = mime.toLowerCase();
  if (m === 'image/heic' || m === 'image/heif' || m === 'image/heic-sequence' || m === 'image/heif-sequence') {
    return true;
  }
  return /\.(heic|heif)$/i.test(name);
}

export function isStillImageName(mime: string, name: string): boolean {
  if (mime.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|avif|bmp|svg|heic|heif)$/i.test(name);
}

export function isMotionClipName(mime: string, name: string): boolean {
  if (mime.startsWith('video/')) return true;
  return /\.(mov|mp4|webm|m4v)$/i.test(name);
}

function readBrandAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function isVideoFtypBrand(brand: string): boolean {
  return (
    brand === 'mp41' ||
    brand === 'mp42' ||
    brand === 'isom' ||
    brand === 'iso2' ||
    brand === 'avc1' ||
    brand === 'M4V ' ||
    brand === 'qt  ' ||
    brand === '3gp4' ||
    brand === '3gp5'
  );
}

/**
 * Extracts an embedded MP4/MOV motion clip from either a JPEG Motion Photo
 * OR a single-file HEIC/HEIF Motion Photo (<= 40 MB).
 */
export async function extractEmbeddedMotionVideo(
  blob: Blob,
  filename = ''
): Promise<Blob | null> {
  const mime = (blob.type || '').toLowerCase();
  const isCandidate =
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    isHeicFile(mime, filename) ||
    mime === '' ||
    mime === 'application/octet-stream';

  if (!isCandidate || blob.size < 4096 || blob.size > 40 * 1024 * 1024) {
    return null;
  }

  try {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    const isJpegHeader = bytes[0] === 0xff && bytes[1] === 0xd8;
    const isIsoBmffHeader =
      bytes.length > 12 &&
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70;

    if (!isJpegHeader && !isIsoBmffHeader) {
      return null;
    }

    // For HEIC containers, skip past the primary `ftyp` header at offset 0..16
    // to locate an appended MP4/QuickTime `ftyp` motion container.
    const scanStart = isIsoBmffHeader ? 32 : 16;

    for (let i = scanStart; i < bytes.length - 16; i++) {
      if (
        bytes[i] === 0x66 &&
        bytes[i + 1] === 0x74 &&
        bytes[i + 2] === 0x79 &&
        bytes[i + 3] === 0x70
      ) {
        const boxStart = i - 4;
        const boxSize =
          ((bytes[boxStart] << 24) |
            (bytes[boxStart + 1] << 16) |
            (bytes[boxStart + 2] << 8) |
            bytes[boxStart + 3]) >>>
          0;

        if (boxSize >= 16 && boxSize <= 128 && boxStart + boxSize < bytes.length) {
          const majorBrand = readBrandAt(bytes, i + 4);
          if (isJpegHeader || isVideoFtypBrand(majorBrand)) {
            const mp4Slice = buffer.slice(boxStart);
            if (mp4Slice.byteLength > 2048) {
              const videoMime = majorBrand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
              return new Blob([mp4Slice], { type: videoMime });
            }
          }
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Decodes a display-only JPEG preview Blob for `.HEIC`/`.HEIF` files on browsers
 * that cannot natively render HEIC in `<img>` (Chrome, Edge, Firefox).
 * The original `.HEIC` file itself is never modified.
 */
export async function decodeHeicPreviewBlob(blob: Blob): Promise<Blob | null> {
  if (blob.size === 0 || blob.size > 40 * 1024 * 1024) return null;
  try {
    const { heicTo } = await import('heic-to');
    const converted = await heicTo({
      blob,
      type: 'image/jpeg',
      quality: 0.92,
    });
    return converted instanceof Blob ? converted : null;
  } catch {
    return null;
  }
}
