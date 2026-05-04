/**
 * grayToPng.ts
 *
 * Encodes a grayscale Uint8Array into a base64 PNG data URI.
 * Pure TypeScript — no native deps.
 *
 * Uses store-mode (BTYPE=00) DEFLATE inside zlib, so no compression
 * algorithm is needed. Output is a valid PNG readable by React Native's
 * <Image> component via `{ uri: 'data:image/png;base64,...' }`.
 */

// ---------------------------------------------------------------------------
// CRC-32 table (precomputed once at module load)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c;
  }
  return t;
})();

function crc32(buf: Uint8Array, offset = 0, length = buf.length - offset): number {
  let crc = 0xffffffff;
  for (let i = offset; i < offset + length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Adler-32 (used inside zlib wrapper)
// ---------------------------------------------------------------------------

function adler32(buf: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < buf.length; i++) {
    s1 = (s1 + buf[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

// ---------------------------------------------------------------------------
// Write helpers
// ---------------------------------------------------------------------------

function writeUint32BE(buf: Uint8Array, offset: number, value: number) {
  buf[offset]     = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>>  8) & 0xff;
  buf[offset + 3] =  value         & 0xff;
}

function writeUint16LE(buf: Uint8Array, offset: number, value: number) {
  buf[offset]     =  value        & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

// ---------------------------------------------------------------------------
// PNG chunk builder
// ---------------------------------------------------------------------------

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = type.split('').map(c => c.charCodeAt(0));
  const chunk = new Uint8Array(4 + 4 + data.length + 4);

  // Length
  writeUint32BE(chunk, 0, data.length);
  // Type
  chunk.set(typeBytes, 4);
  // Data
  chunk.set(data, 8);
  // CRC (type + data)
  const crc = crc32(chunk, 4, 4 + data.length);
  writeUint32BE(chunk, 8 + data.length, crc);

  return chunk;
}

// ---------------------------------------------------------------------------
// Zlib store-mode wrapper (no compression)
//
// Structure:
//   CMF (1 byte) = 0x78  — deflate, 32K window
//   FLG (1 byte) = 0x01  — no preset dict, check bits adjusted
//   [DEFLATE blocks in BTYPE=00 store mode]
//   Adler-32 (4 bytes BE)
// ---------------------------------------------------------------------------

const MAX_STORE_BLOCK = 65535; // max bytes per DEFLATE stored block

function zlibStore(raw: Uint8Array): Uint8Array {
  const numBlocks = Math.ceil(raw.length / MAX_STORE_BLOCK) || 1;

  // Each stored block: 1 (BFINAL/BTYPE) + 2 (LEN) + 2 (NLEN) + LEN bytes
  const deflateSize = numBlocks * 5 + raw.length;
  const zlibSize    = 2 + deflateSize + 4; // CMF + FLG + deflate + Adler-32

  const out = new Uint8Array(zlibSize);
  let pos = 0;

  // zlib header
  out[pos++] = 0x78; // CMF
  out[pos++] = 0x01; // FLG (check bits: 0x7801 % 31 === 0 ✓)

  // DEFLATE stored blocks
  let srcPos = 0;
  for (let b = 0; b < numBlocks; b++) {
    const blockLen = Math.min(MAX_STORE_BLOCK, raw.length - srcPos);
    const isFinal  = b === numBlocks - 1;

    out[pos++] = isFinal ? 0x01 : 0x00; // BFINAL | (BTYPE=00 << 1)
    writeUint16LE(out, pos, blockLen);         pos += 2;
    writeUint16LE(out, pos, (~blockLen) & 0xffff); pos += 2;

    out.set(raw.subarray(srcPos, srcPos + blockLen), pos);
    pos    += blockLen;
    srcPos += blockLen;
  }

  // Adler-32 checksum (big-endian)
  writeUint32BE(out, pos, adler32(raw));

  return out;
}

// ---------------------------------------------------------------------------
// Main encoder
// ---------------------------------------------------------------------------

/**
 * Converts a flat grayscale Uint8Array (1 byte per pixel) into a
 * base64-encoded PNG string suitable for use as a React Native Image source:
 *
 *   `{ uri: 'data:image/png;base64,' + grayToPngBase64(pixels, w, h) }`
 *
 * @param pixels  Grayscale pixel data, row-major, width × height bytes
 * @param width   Image width in pixels
 * @param height  Image height in pixels
 */
export function grayToPngBase64(
  pixels: Uint8Array,
  width:  number,
  height: number,
): string {
  // ── PNG signature ──────────────────────────────────────────────────────────
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  // ── IHDR chunk ─────────────────────────────────────────────────────────────
  const ihdrData = new Uint8Array(13);
  writeUint32BE(ihdrData, 0, width);
  writeUint32BE(ihdrData, 4, height);
  ihdrData[8]  = 8; // bit depth
  ihdrData[9]  = 0; // color type 0 = grayscale
  ihdrData[10] = 0; // compression method (deflate)
  ihdrData[11] = 0; // filter method
  ihdrData[12] = 0; // interlace method (none)
  const ihdr = makeChunk('IHDR', ihdrData);

  // ── Filtered scanlines (filter type 0 = None prepended to each row) ───────
  // Each row: [0x00] + [width bytes of pixel data]
  const filtered = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y++) {
    filtered[y * (width + 1)] = 0; // filter type None
    filtered.set(
      pixels.subarray(y * width, y * width + width),
      y * (width + 1) + 1,
    );
  }

  // ── IDAT chunk (zlib-wrapped deflate store) ────────────────────────────────
  const idat = makeChunk('IDAT', zlibStore(filtered));

  // ── IEND chunk ─────────────────────────────────────────────────────────────
  const iend = makeChunk('IEND', new Uint8Array(0));

  // ── Concatenate all parts ─────────────────────────────────────────────────
  const totalLen = signature.length + ihdr.length + idat.length + iend.length;
  const png = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of [signature, ihdr, idat, iend]) {
    png.set(part, offset);
    offset += part.length;
  }

  // ── Base64 encode ─────────────────────────────────────────────────────────
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let b64 = '';
  let i = 0;
  while (i < png.length) {
    const b0 = png[i++] ?? 0;
    const b1 = png[i++] ?? 0;
    const b2 = png[i++] ?? 0;
    b64 +=
      chars[b0 >> 2] +
      chars[((b0 & 3) << 4) | (b1 >> 4)] +
      chars[((b1 & 15) << 2) | (b2 >> 6)] +
      chars[b2 & 63];
  }
  const rem = png.length % 3;
  if (rem === 1)      { b64 = b64.slice(0, -2) + '=='; }
  else if (rem === 2) { b64 = b64.slice(0, -1) + '='; }

  return b64;
}

/** Convenience: returns the full data URI string. */
export function grayToDataUri(
  pixels: Uint8Array,
  width:  number,
  height: number,
): string {
  return 'data:image/png;base64,' + grayToPngBase64(pixels, width, height);
}
