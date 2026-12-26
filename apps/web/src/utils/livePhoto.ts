/**
 * Live Photo & Android Motion Photo utilities:
 * 1. Detects & extracts embedded MP4 motion clips inside Android Motion Photos
 *    (Google Pixel `PXL_*.MP.jpg`, Samsung Motion Photos) by locating the ISO BMFF `ftyp` box.
 * 2. Pairs Apple iOS Live Photos (`IMG_0421.JPG`/`.HEIC` + `IMG_0421.MOV`) and
 *    poyo Live Camera captures (`live-HHMMSS.png` + `live-HHMMSS.webm`/`.mp4`).
 */

export function getFileStem(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return (dot > 0 ? filename.slice(0, dot) : filename).toLowerCase().trim();
}

export function isStillImageName(mime: string, name: string): boolean {
  if (mime.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|avif|bmp|svg|heic|heif)$/i.test(name);
}

export function isMotionClipName(mime: string, name: string): boolean {
  if (mime.startsWith('video/')) return true;
  return /\.(mov|mp4|webm|m4v)$/i.test(name);
}

/**
 * Extracts an embedded MP4 motion video from an Android Motion Photo JPEG (<= 25 MB).
 * Searches for `[size 4B]['f','t','y','p']` following the still JPEG image data.
 */
export async function extractAndroidMotionVideo(blob: Blob): Promise<Blob | null> {
  const isJpeg =
    blob.type === 'image/jpeg' ||
    blob.type === 'image/jpg' ||
    blob.type === '' ||
    blob.type === 'application/octet-stream';

  if (!isJpeg || blob.size < 4096 || blob.size > 25 * 1024 * 1024) {
    return null;
  }

  try {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    // Verify JPEG SOI marker (0xFF 0xD8)
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return null;
    }

    // Scan for MP4 'ftyp' signature (0x66 0x74 0x79 0x70) starting at box offset +4
    for (let i = 16; i < bytes.length - 12; i++) {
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
        // Valid ISO BMFF ftyp box size is typically 16..64 bytes
        if (boxSize >= 16 && boxSize <= 128 && boxStart + boxSize < bytes.length) {
          const mp4Slice = buffer.slice(boxStart);
          if (mp4Slice.byteLength > 2048) {
            return new Blob([mp4Slice], { type: 'video/mp4' });
          }
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}
