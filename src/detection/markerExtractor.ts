/**
 * markerExtractor.ts
 *
 * Crops, cleans, and resizes a detected Marker 1 region to a canonical
 * 300 × 300 grayscale image — pure TypeScript, no native deps.
 *
 * Pipeline:
 *   1. cropMarker()        — exact bounding-box crop from grayscale buffer
 *   2. removeBackground()  — flood-fill from edges to isolate marker pixels
 *   3. resizeBilinear()    — high-quality resize to target dimensions
 *   4. extractMarker()     — convenience wrapper for all three steps
 */

import {applyThreshold, computeOtsuThreshold} from './markerDetector';
import type {BoundingBox} from './markerDetector';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface GrayImage {
  data:   Uint8Array;
  width:  number;
  height: number;
}

export interface ExtractionResult {
  /** 300 × 300 grayscale image ready for further processing */
  image: GrayImage;
  /** Otsu threshold used during background removal */
  threshold: number;
}

// ---------------------------------------------------------------------------
// Step 1 — Exact bounding-box crop (no padding)
// ---------------------------------------------------------------------------

/**
 * Crops a rectangular region from a flat grayscale Uint8Array.
 *
 * The crop is axis-aligned (no skew) and contains exactly the pixels
 * inside [box.x, box.x+box.w) × [box.y, box.y+box.h).
 *
 * @param src   Source grayscale image
 * @param box   Bounding box returned by detectMarker1()
 * @returns     New GrayImage containing only the marker region
 */
export function cropMarker(src: GrayImage, box: BoundingBox): GrayImage {
  // Clamp box to source boundaries to avoid out-of-range reads
  const x0 = Math.max(0, box.x);
  const y0 = Math.max(0, box.y);
  const x1 = Math.min(src.width,  box.x + box.w);
  const y1 = Math.min(src.height, box.y + box.h);

  const cropW = x1 - x0;
  const cropH = y1 - y0;

  if (cropW <= 0 || cropH <= 0) {
    throw new Error(`[cropMarker] degenerate box: ${JSON.stringify(box)}`);
  }

  const out = new Uint8Array(cropW * cropH);

  for (let row = 0; row < cropH; row++) {
    const srcRowStart = (y0 + row) * src.width + x0;
    const dstRowStart = row * cropW;
    // Copy one full row at a time
    out.set(src.data.subarray(srcRowStart, srcRowStart + cropW), dstRowStart);
  }

  return {data: out, width: cropW, height: cropH};
}

// ---------------------------------------------------------------------------
// Step 2 — Background removal via edge flood-fill
// ---------------------------------------------------------------------------

/**
 * Removes background from a cropped grayscale marker image.
 *
 * Strategy:
 *   1. Compute Otsu threshold → binary image (0=dark, 255=light)
 *   2. Flood-fill from all four edges, marking reachable LIGHT pixels
 *      as "background" (they are outside the marker border)
 *   3. Replace background pixels with 255 (pure white) in the output
 *   4. Keep interior pixels (dark border + white center + corner square)
 *      exactly as they are in the source grayscale
 *
 * This works because the thick dark border of Marker 1 acts as a natural
 * flood-fill barrier — background light pixels cannot reach the interior.
 *
 * @param cropped  Output of cropMarker()
 * @returns        GrayImage with background set to 255, marker preserved
 */
export function removeBackground(cropped: GrayImage): {
  image: GrayImage;
  threshold: number;
} {
  const {data, width, height} = cropped;
  const n = width * height;

  // ── Compute threshold ─────────────────────────────────────────────────────
  const threshold = computeOtsuThreshold(data);
  const binary    = applyThreshold(data, threshold); // 0=dark, 255=light

  // ── Flood-fill from edges to label background light pixels ───────────────
  // background[i] = 1  → pixel is reachable light (background)
  // background[i] = 0  → pixel is inside the marker or is dark (border/square)
  const background = new Uint8Array(n);
  const queue      = new Int32Array(n);
  let head = 0;
  let tail = 0;

  // Seed: all LIGHT pixels on the four border rows/columns
  function seed(idx: number) {
    if (binary[idx] === 255 && !background[idx]) {
      background[idx] = 1;
      queue[tail++]   = idx;
    }
  }

  for (let x = 0; x < width; x++) {
    seed(x);                          // top row
    seed((height - 1) * width + x);  // bottom row
  }
  for (let y = 0; y < height; y++) {
    seed(y * width);                  // left column
    seed(y * width + width - 1);     // right column
  }

  // BFS — 4-connected, only spread to light pixels
  while (head < tail) {
    const idx = queue[head++];
    const px  = idx % width;
    const py  = (idx - px) / width;

    const neighbors: number[] = [];
    if (py > 0)          { neighbors.push(idx - width); }
    if (py < height - 1) { neighbors.push(idx + width); }
    if (px > 0)          { neighbors.push(idx - 1);     }
    if (px < width - 1)  { neighbors.push(idx + 1);     }

    for (const n of neighbors) {
      if (binary[n] === 255 && !background[n]) {
        background[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  // ── Build output: replace background with 255, keep marker pixels ─────────
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = background[i] ? 255 : data[i];
  }

  return {
    image:     {data: out, width, height},
    threshold,
  };
}

// ---------------------------------------------------------------------------
// Step 3 — Bilinear resize to target dimensions (no padding, no skew)
// ---------------------------------------------------------------------------

/**
 * Resizes a grayscale GrayImage to exactly targetW × targetH using
 * bilinear interpolation for smooth, artifact-free output.
 *
 * Bilinear interpolation blends the 4 nearest source pixels weighted by
 * fractional coordinate offsets — much sharper than nearest-neighbour for
 * upscaling and avoids aliasing on downscale.
 *
 * The output always has exactly targetW × targetH pixels with no padding.
 *
 * @param src      Input GrayImage (any size)
 * @param targetW  Output width  in pixels
 * @param targetH  Output height in pixels
 */
export function resizeBilinear(
  src: GrayImage,
  targetW: number,
  targetH: number,
): GrayImage {
  const {data: srcData, width: srcW, height: srcH} = src;
  const out = new Uint8Array(targetW * targetH);

  // Scale factors: map each destination pixel back to source coordinates
  const scaleX = srcW  / targetW;
  const scaleY = srcH / targetH;

  for (let dy = 0; dy < targetH; dy++) {
    // Source Y coordinate (fractional)
    const sy  = (dy + 0.5) * scaleY - 0.5;
    const sy0 = Math.max(0, Math.floor(sy));
    const sy1 = Math.min(srcH - 1, sy0 + 1);
    const fy  = sy - sy0; // fractional part [0,1)

    for (let dx = 0; dx < targetW; dx++) {
      // Source X coordinate (fractional)
      const sx  = (dx + 0.5) * scaleX - 0.5;
      const sx0 = Math.max(0, Math.floor(sx));
      const sx1 = Math.min(srcW - 1, sx0 + 1);
      const fx  = sx - sx0; // fractional part [0,1)

      // Four neighbouring source pixels
      const p00 = srcData[sy0 * srcW + sx0]; // top-left
      const p10 = srcData[sy0 * srcW + sx1]; // top-right
      const p01 = srcData[sy1 * srcW + sx0]; // bottom-left
      const p11 = srcData[sy1 * srcW + sx1]; // bottom-right

      // Bilinear blend
      const top    = p00 + fx * (p10 - p00);
      const bottom = p01 + fx * (p11 - p01);
      const value  = top  + fy * (bottom - top);

      out[dy * targetW + dx] = Math.round(value);
    }
  }

  return {data: out, width: targetW, height: targetH};
}

// ---------------------------------------------------------------------------
// Combined convenience function
// ---------------------------------------------------------------------------

/** Output dimensions for all extracted marker images. */
export const MARKER_OUTPUT_SIZE = 300;

/**
 * Full marker extraction pipeline:
 *
 *   cropMarker()        → exact bounding-box crop
 *   removeBackground()  → flood-fill background → white
 *   resizeBilinear()    → 300 × 300
 *
 * @param srcGray  Full downsampled grayscale image from the worklet
 * @param srcW     Width  of srcGray
 * @param srcH     Height of srcGray
 * @param box      Bounding box from MarkerDetectionResult
 *
 * @returns ExtractionResult with a 300×300 GrayImage and debug info
 *
 * @example
 * ```ts
 * const result = detectMarker1(grayPixels, w, h);
 * if (result.detected && result.box) {
 *   const extracted = extractMarker(grayPixels, w, h, result.box);
 *   // extracted.image is 300×300, background-free grayscale
 * }
 * ```
 */
export function extractMarker(
  srcGray: Uint8Array,
  srcW:    number,
  srcH:    number,
  box:     BoundingBox,
): ExtractionResult {
  // 1. Crop exact bounding box
  const cropped = cropMarker(
    {data: srcGray, width: srcW, height: srcH},
    box,
  );

  // 2. Remove background via edge flood-fill
  const {image: cleaned, threshold} = removeBackground(cropped);

  // 3. Resize to 300 × 300 (bilinear, no padding, no skew)
  const resized = resizeBilinear(cleaned, MARKER_OUTPUT_SIZE, MARKER_OUTPUT_SIZE);

  return {image: resized, threshold};
}
