/**
 * markerDetector.ts
 *
 * Pure-TypeScript Marker 1 detection pipeline.
 *
 * Marker 1 shape:
 *   ┌──────────────────────────┐
 *   │████████████████████████ │  ← thick black border
 *   │██ ┌────────────────┐ ██ │
 *   │██ │ ■              │ ██ │  ← small black square top-left
 *   │██ │   (white)      │ ██ │
 *   │██ └────────────────┘ ██ │
 *   │████████████████████████ │
 *   └──────────────────────────┘
 *
 * Pipeline (all JS, no native deps):
 *   1. Decode base64 grayscale pixels (already downsampled by worklet)
 *   2. Otsu threshold → binary image
 *   3. BFS connected-component labeling on dark pixels
 *   4. Filter candidates by size + squareness
 *   5. Validate thick dark border band
 *   6. Validate large white interior
 *   7. Validate small dark square in top-left of interior
 */

import {
  MAX_COMPONENT_PIXELS,
  MIN_GLOBAL_DARK_RATIO,
  MAX_GLOBAL_DARK_RATIO,
  SCORE_SAMPLE_STRIDE,
  MIN_STORE_CONFIDENCE,
} from '../utils/perfConfig';

// Re-export for external use
export {MIN_STORE_CONFIDENCE};

export interface BoundingBox {
  x: number; // pixels in the processed (downsampled) image
  y: number;
  w: number;
  h: number;
}

/**
 * Which corner of the interior holds the small dark square.
 * Used to determine how many 90° CW rotations are needed.
 *
 *   Corner      │ Rotations to reach top-left
 *   ────────────┼────────────────────────────
 *   TOP_LEFT    │ 0  (already correct)
 *   TOP_RIGHT   │ 1× 90° CCW  (= 3× 90° CW)
 *   BOTTOM_RIGHT│ 2× 90° CW   (= 180°)
 *   BOTTOM_LEFT │ 1× 90° CW
 */
export type MarkerCorner =
  | 'TOP_LEFT'
  | 'TOP_RIGHT'
  | 'BOTTOM_LEFT'
  | 'BOTTOM_RIGHT'
  | 'UNKNOWN';

export interface MarkerDetectionResult {
  detected: boolean;
  /** 0–1 composite score from all validation checks */
  confidence: number;
  /** Bounding box in the processed image coordinate space */
  box?: BoundingBox;
  /**
   * Which corner of the interior the small square was found in
   * BEFORE any rotation correction.
   */
  rawCorner?: MarkerCorner;
  /**
   * Clockwise rotations applied to reach canonical orientation
   * (small square in top-left). Value: 0 | 1 | 2 | 3.
   */
  rotationsApplied?: number;
  /**
   * Human-readable description, e.g. "rotated 90° CW × 2 (180°)".
   */
  orientationLabel?: string;
  debug: {
    totalComponents: number;
    candidates: number;
    otsuThreshold: number;
    cornerScores?: Record<MarkerCorner, number>;
    failReason?: string;
  };
}

// ---------------------------------------------------------------------------
// Config — tune these for lighting / marker size variation
// ---------------------------------------------------------------------------

const CFG = {
  /** Minimum side length as a fraction of image width */
  MIN_SIDE_RATIO: 0.12,
  /** Maximum side length as a fraction of image width */
  MAX_SIDE_RATIO: 0.95,
  /** Minimum aspect ratio (min/max of w,h) — 0.7 allows mild perspective */
  MIN_SQUARENESS: 0.70,
  /** Fraction of box side used as the border sampling band (from each edge) */
  BORDER_BAND_RATIO: 0.14,
  /** Fraction from each edge to start the interior region */
  INTERIOR_INSET_RATIO: 0.18,
  /** Fraction of interior used as the top-left corner region */
  TL_REGION_RATIO: 0.35,
  /** Min fraction of dark pixels required in the border band */
  MIN_BORDER_DARK: 0.50,
  /** Min fraction of white pixels required in the interior */
  MIN_INTERIOR_WHITE: 0.72,
  /** Min fraction of dark pixels in the top-left corner region */
  MIN_TL_DARK: 0.18,
  /** Min ratio of TL darkness vs rest-of-interior darkness (discrimination) */
  MIN_TL_DISCRIMINATION: 2.5,
} as const;

// ---------------------------------------------------------------------------
// Step 1 — Decode base64 grayscale
// ---------------------------------------------------------------------------

/**
 * Decodes a base64 string to a Uint8Array.
 * Works in React Native (Hermes) where atob is available globally.
 */
export function base64ToGray(b64: string): Uint8Array {
  // atob is available in Hermes / RN 0.71+
  const binary = (global as any).atob
    ? (global as any).atob(b64)
    : Buffer.from(b64, 'base64').toString('binary');
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Step 2 — Otsu threshold
// ---------------------------------------------------------------------------

export function computeOtsuThreshold(gray: Uint8Array): number {
  // Build histogram
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) {
    hist[gray[i]]++;
  }
  const total = gray.length;
  for (let i = 0; i < 256; i++) {
    hist[i] /= total;
  }

  let sumB = 0;
  let wB = 0;
  let maximum = 0;
  let best = 128;
  let sum1 = 0;
  for (let i = 0; i < 256; i++) {
    sum1 += i * hist[i];
  }

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) {
      continue;
    }
    const wF = 1 - wB;
    if (wF === 0) {
      break;
    }
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum1 - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maximum) {
      maximum = between;
      best = t;
    }
  }
  return best;
}

/**
 * Returns binary image: 0 = dark (below threshold), 255 = light.
 */
export function applyThreshold(gray: Uint8Array, t: number): Uint8Array {
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    out[i] = gray[i] < t ? 0 : 255;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Step 3 — Connected component labeling (BFS on dark pixels)
// ---------------------------------------------------------------------------

interface Component {
  pixelCount: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function labelDarkComponents(
  binary: Uint8Array,
  width: number,
  height: number,
): Component[] {
  const visited = new Uint8Array(binary.length); // 0 = unvisited
  const components: Component[] = [];
  const queue = new Int32Array(binary.length); // pre-allocated queue

  for (let start = 0; start < binary.length; start++) {
    if (binary[start] !== 0 || visited[start]) {
      continue;
    }

    // BFS from this dark, unvisited pixel
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    const comp: Component = {
      pixelCount: 0,
      minX: width,
      minY: height,
      maxX: 0,
      maxY: 0,
    };

    while (head < tail) {
      const idx = queue[head++];
      const px = idx % width;
      const py = (idx - px) / width;

      comp.pixelCount++;

      // ── BFS component size cap ────────────────────────────────────────────
      // Prevents O(n) blowup on large dark backgrounds. Components bigger
      // than MAX_COMPONENT_PIXELS cannot be marker borders — reject early.
      if (comp.pixelCount > MAX_COMPONENT_PIXELS) {
        // Mark remaining queued pixels as visited to avoid re-processing
        for (let r = head; r < tail; r++) { visited[queue[r]] = 1; }
        comp.pixelCount = MAX_COMPONENT_PIXELS + 1; // flag as oversized
        break;
      }

      if (px < comp.minX) { comp.minX = px; }
      if (px > comp.maxX) { comp.maxX = px; }
      if (py < comp.minY) { comp.minY = py; }
      if (py > comp.maxY) { comp.maxY = py; }

      // 4-connected neighbors
      const neighbors =
        py > 0          ? [idx - width] : [];
      if (py < height - 1) { neighbors.push(idx + width); }
      if (px > 0)          { neighbors.push(idx - 1); }
      if (px < width - 1)  { neighbors.push(idx + 1); }

      for (const n of neighbors) {
        if (binary[n] === 0 && !visited[n]) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    // Skip oversized components (flagged by BFS cap above)
    if (comp.pixelCount > MAX_COMPONENT_PIXELS) { continue; }
    components.push(comp);
  }

  return components;
}

// ---------------------------------------------------------------------------
// Step 4 & 5 — Filter candidates by size and squareness
// ---------------------------------------------------------------------------

function componentToBox(c: Component): BoundingBox {
  return {
    x: c.minX,
    y: c.minY,
    w: c.maxX - c.minX + 1,
    h: c.maxY - c.minY + 1,
  };
}

function isSquareCandidate(
  box: BoundingBox,
  imageWidth: number,
): boolean {
  const side = Math.min(box.w, box.h);
  const maxSide = Math.max(box.w, box.h);
  const squareness = side / maxSide;
  const relSize = side / imageWidth;

  return (
    squareness >= CFG.MIN_SQUARENESS &&
    relSize >= CFG.MIN_SIDE_RATIO &&
    relSize <= CFG.MAX_SIDE_RATIO
  );
}

// ---------------------------------------------------------------------------
// Step 5 — Sample pixel ratios inside a region (used by validators)
// ---------------------------------------------------------------------------

/** Returns fraction of dark pixels (value === 0) in a rectangular region. */
function darkRatioInRegion(
  binary: Uint8Array,
  imgW:   number,
  rx:     number,
  ry:     number,
  rw:     number,
  rh:     number,
): number {
  if (rw <= 0 || rh <= 0) { return 0; }
  let dark = 0;
  let total = 0;
  for (let y = ry; y < ry + rh; y += SCORE_SAMPLE_STRIDE) {
    for (let x = rx; x < rx + rw; x += SCORE_SAMPLE_STRIDE) {
      if (binary[y * imgW + x] === 0) { dark++; }
      total++;
    }
  }
  return total > 0 ? dark / total : 0;
}

// ---------------------------------------------------------------------------
// Step 5 — Validate thick dark border band
// ---------------------------------------------------------------------------

/**
 * Samples the outer border band of the bounding box.
 * Returns dark pixel fraction (should be high for Marker 1).
 */
function scoreBorderDark(
  binary: Uint8Array,
  imgW: number,
  box: BoundingBox,
): number {
  const band = Math.max(2, Math.round(Math.min(box.w, box.h) * CFG.BORDER_BAND_RATIO));
  // Top band
  const top    = darkRatioInRegion(binary, imgW, box.x, box.y, box.w, band);
  // Bottom band
  const bottom = darkRatioInRegion(binary, imgW, box.x, box.y + box.h - band, box.w, band);
  // Left band
  const left   = darkRatioInRegion(binary, imgW, box.x, box.y, band, box.h);
  // Right band
  const right  = darkRatioInRegion(binary, imgW, box.x + box.w - band, box.y, band, box.h);

  return (top + bottom + left + right) / 4;
}

// ---------------------------------------------------------------------------
// Step 6 — Validate large white interior
// ---------------------------------------------------------------------------

/**
 * Samples the interior of the bounding box (after inset).
 * Returns white pixel fraction (should be high for Marker 1).
 */
function scoreInteriorWhite(
  binary: Uint8Array,
  imgW: number,
  box: BoundingBox,
): number {
  const inset = Math.max(2, Math.round(Math.min(box.w, box.h) * CFG.INTERIOR_INSET_RATIO));
  const ix = box.x + inset;
  const iy = box.y + inset;
  const iw = box.w - inset * 2;
  const ih = box.h - inset * 2;
  const darkRatio = darkRatioInRegion(binary, imgW, ix, iy, iw, ih);
  return 1 - darkRatio; // white ratio
}

// ---------------------------------------------------------------------------
// Step 7 — Validate small dark square in top-left of interior
// ---------------------------------------------------------------------------

/**
 * Checks the top-left region of the interior for the small marker square.
 * Returns a discrimination score: (TL dark ratio) / (rest dark ratio).
 * High score = dark cluster concentrated in top-left ✓.
 */
function scoreTopLeftSquare(
  binary: Uint8Array,
  imgW: number,
  box: BoundingBox,
): {tlDark: number; discrimination: number} {
  const inset = Math.max(2, Math.round(Math.min(box.w, box.h) * CFG.INTERIOR_INSET_RATIO));
  const ix = box.x + inset;
  const iy = box.y + inset;
  const iw = box.w - inset * 2;
  const ih = box.h - inset * 2;

  // Top-left sub-region
  const tlW = Math.round(iw * CFG.TL_REGION_RATIO);
  const tlH = Math.round(ih * CFG.TL_REGION_RATIO);

  const tlDark   = darkRatioInRegion(binary, imgW, ix, iy, tlW, tlH);

  // Rest of interior (everything except top-left)
  // Approximate as right column + bottom strip (avoids double-counting)
  const restDark = darkRatioInRegion(binary, imgW, ix + tlW, iy, iw - tlW, ih) * 0.5 +
                   darkRatioInRegion(binary, imgW, ix, iy + tlH, tlW, ih - tlH) * 0.5;

  const discrimination = restDark > 0.01 ? tlDark / restDark : tlDark * 10;

  return {tlDark, discrimination};
}

// ---------------------------------------------------------------------------
// Orientation — rotate grayscale image 90° clockwise
// ---------------------------------------------------------------------------

/**
 * Rotates a flat grayscale Uint8Array 90° clockwise.
 *
 * For a W×H image, the output is H×W (width and height swap).
 *
 * Mapping:  src[y][x]  →  dst[x][H - 1 - y]
 * i.e.      srcIdx = y*W + x
 *           dstIdx = x*H + (H - 1 - y)
 */
export function rotate90CW(
  src: Uint8Array,
  srcW: number,
  srcH: number,
): {data: Uint8Array; width: number; height: number} {
  const dst = new Uint8Array(srcW * srcH);
  const dstW = srcH; // output width  = source height
  // const dstH = srcW; // output height = source width (unused but documented)

  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const srcIdx = y * srcW + x;
      // In the rotated image: column = y, row = (srcW - 1 - x)
      const dstIdx = (srcW - 1 - x) * dstW + y;
      dst[dstIdx] = src[srcIdx];
    }
  }

  return {data: dst, width: dstW, height: srcW};
}

// ---------------------------------------------------------------------------
// Orientation — score all four corners of the interior
// ---------------------------------------------------------------------------

/**
 * Samples the dark-pixel ratio in each of the four corner sub-regions
 * of the marker interior and returns which corner has the most dark pixels
 * (i.e. where the small black square sits).
 *
 * Corner regions are each `TL_REGION_RATIO` × `TL_REGION_RATIO` of the
 * interior area (after border inset).
 *
 *   ┌──────────────────┐
 *   │ TL  │        TR │   ← sampled sub-regions
 *   │─────┤   ...  ───│
 *   │     │           │
 *   │─────┤   ...  ───│
 *   │ BL  │        BR │
 *   └──────────────────┘
 */
export function detectCornerPosition(
  binary: Uint8Array,
  imgW: number,
  box: BoundingBox,
): {corner: MarkerCorner; scores: Record<MarkerCorner, number>} {
  const inset = Math.max(2, Math.round(Math.min(box.w, box.h) * CFG.INTERIOR_INSET_RATIO));
  const ix = box.x + inset;
  const iy = box.y + inset;
  const iw = box.w - inset * 2;
  const ih = box.h - inset * 2;

  // Corner sub-region size
  const cw = Math.round(iw * CFG.TL_REGION_RATIO);
  const ch = Math.round(ih * CFG.TL_REGION_RATIO);

  // Sample each corner
  const tl = darkRatioInRegion(binary, imgW, ix,          iy,          cw, ch);
  const tr = darkRatioInRegion(binary, imgW, ix + iw - cw, iy,          cw, ch);
  const bl = darkRatioInRegion(binary, imgW, ix,          iy + ih - ch, cw, ch);
  const br = darkRatioInRegion(binary, imgW, ix + iw - cw, iy + ih - ch, cw, ch);

  const scores: Record<MarkerCorner, number> = {
    TOP_LEFT:     tl,
    TOP_RIGHT:    tr,
    BOTTOM_LEFT:  bl,
    BOTTOM_RIGHT: br,
    UNKNOWN:      0,
  };

  // The winning corner must be significantly darker than all others
  const max = Math.max(tl, tr, bl, br);
  const secondMax = [tl, tr, bl, br].sort((a, b) => b - a)[1];

  // Require the winner to be at least 1.8× the second-best to avoid ambiguity
  if (max < CFG.MIN_TL_DARK || max < secondMax * 1.8) {
    return {corner: 'UNKNOWN', scores};
  }

  let corner: MarkerCorner = 'UNKNOWN';
  if (max === tl)      { corner = 'TOP_LEFT'; }
  else if (max === tr) { corner = 'TOP_RIGHT'; }
  else if (max === bl) { corner = 'BOTTOM_LEFT'; }
  else                 { corner = 'BOTTOM_RIGHT'; }

  return {corner, scores};
}

// ---------------------------------------------------------------------------
// Orientation — map corner → clockwise rotations needed
// ---------------------------------------------------------------------------

/**
 * Returns how many 90° CW rotations are needed to bring the small square
 * to the TOP_LEFT position.
 *
 * Visual reasoning:
 *
 *  If square is in TOP_RIGHT  → rotate 90° CCW = 3 × 90° CW
 *
 *    Before:              After 3×CW:
 *    ┌──────┐             ┌──────┐
 *    │   ■  │             │ ■    │
 *    │      │    ──→      │      │
 *    └──────┘             └──────┘
 *
 *  If square is in BOTTOM_RIGHT → rotate 180° = 2 × 90° CW
 *
 *  If square is in BOTTOM_LEFT  → rotate 90° CW = 1 × 90° CW
 */
const CORNER_TO_CW_ROTATIONS: Record<MarkerCorner, number> = {
  TOP_LEFT:     0, // already correct
  TOP_RIGHT:    3, // 3 × 90° CW  =  90° CCW
  BOTTOM_RIGHT: 2, // 2 × 90° CW  = 180°
  BOTTOM_LEFT:  1, // 1 × 90° CW
  UNKNOWN:      0, // cannot determine — leave as-is
};

const ROTATION_LABELS: Record<number, string> = {
  0: 'no rotation needed',
  1: 'rotated 90° CW',
  2: 'rotated 180°',
  3: 'rotated 90° CCW',
};

/**
 * Given a grayscale image and the detected corner of the small square,
 * applies the minimum number of 90° CW rotations to put the square in
 * the TOP_LEFT, then returns the corrected image + rotation metadata.
 */
export function normalizeOrientation(
  gray: Uint8Array,
  width: number,
  height: number,
  corner: MarkerCorner,
): {
  data: Uint8Array;
  width: number;
  height: number;
  rotationsApplied: number;
  orientationLabel: string;
} {
  const rotations = CORNER_TO_CW_ROTATIONS[corner];

  let data = gray;
  let w = width;
  let h = height;

  for (let i = 0; i < rotations; i++) {
    const result = rotate90CW(data, w, h);
    data = result.data;
    w    = result.width;
    h    = result.height;
  }

  return {
    data,
    width:  w,
    height: h,
    rotationsApplied: rotations,
    orientationLabel: ROTATION_LABELS[rotations] ?? `${rotations} rotations`,
  };
}

// ---------------------------------------------------------------------------
// Main detection function
// ---------------------------------------------------------------------------

export function detectMarker1(
  grayPixels: Uint8Array,
  width:  number,
  height: number,
): MarkerDetectionResult {
  // ── Fast pre-filter (O(n/4) scan, skips Otsu+BFS on obvious non-frames) ───
  if (!passesGlobalDarkFilter(grayPixels)) {
    return {
      detected: false, confidence: 0,
      debug: {totalComponents: 0, candidates: 0, otsuThreshold: 0, failReason: 'pre_filter'},
    };
  }

  // ── Otsu threshold ───────────────────────────────────────────────────────────────
  const otsuT = computeOtsuThreshold(grayPixels);
  const binary = applyThreshold(grayPixels, otsuT);

  // ── Connected components ──────────────────────────────────────────────────
  const components = labelDarkComponents(binary, width, height);

  // ── Filter candidates ─────────────────────────────────────────────────────
  const candidates = components.filter(c => {
    const box = componentToBox(c);
    return isSquareCandidate(box, width);
  });

  if (candidates.length === 0) {
    return {
      detected: false,
      confidence: 0,
      debug: {
        totalComponents: components.length,
        candidates: 0,
        otsuThreshold: otsuT,
        failReason: 'no_square_candidates',
      },
    };
  }

  // ── Score each candidate ──────────────────────────────────────────────────
  let bestResult: MarkerDetectionResult | null = null;
  let bestConfidence = 0;

  for (const comp of candidates) {
    const box = componentToBox(comp);

    const borderScore   = scoreBorderDark(binary, width, box);
    const interiorScore = scoreInteriorWhite(binary, width, box);

    // Hard reject on structural checks first (cheap)
    if (borderScore   < CFG.MIN_BORDER_DARK)   { continue; }
    if (interiorScore < CFG.MIN_INTERIOR_WHITE) { continue; }

    // ── Orientation detection ───────────────────────────────────────────────
    // Sample all 4 corners to find where the small dark square sits.
    const {corner: rawCorner, scores: cornerScores} =
      detectCornerPosition(binary, width, box);

    // Derive dark ratio of the winning corner for threshold check
    const winningCornerDark = cornerScores[rawCorner];
    if (winningCornerDark < CFG.MIN_TL_DARK) { continue; }

    // Discrimination: winning corner must be clearly darker than the others
    const sortedScores = Object.entries(cornerScores)
      .filter(([k]) => k !== 'UNKNOWN')
      .map(([, v]) => v)
      .sort((a, b) => b - a);
    const discrimination =
      sortedScores[1] > 0.01
        ? sortedScores[0] / sortedScores[1]
        : sortedScores[0] * 10;
    if (discrimination < CFG.MIN_TL_DISCRIMINATION) { continue; }

    // ── Orientation normalisation ───────────────────────────────────────────
    // Rotate the grayscale image until the small square is in the top-left.
    const {
      data:  normalizedGray,
      width: normW,
      height: normH,
      rotationsApplied,
      orientationLabel,
    } = normalizeOrientation(grayPixels, width, height, rawCorner);

    // Re-run detection on the normalised image to get an accurate confidence
    // score with the square always in the top-left position.
    const normOtsuT  = computeOtsuThreshold(normalizedGray);
    const normBinary = applyThreshold(normalizedGray, normOtsuT);
    const normComps  = labelDarkComponents(normBinary, normW, normH);
    const normCands  = normComps.filter(c => isSquareCandidate(componentToBox(c), normW));

    // Pick the largest square component in the normalised image
    const normComp = normCands.reduce<Component | null>((best, c) => {
      const b = componentToBox(c);
      return !best || b.w * b.h > (componentToBox(best).w * componentToBox(best).h)
        ? c
        : best;
    }, null);

    if (!normComp) { continue; }
    const normBox   = componentToBox(normComp);
    const {tlDark}  = scoreTopLeftSquare(normBinary, normW, normBox);

    // Squareness score
    const squareness = Math.min(normBox.w, normBox.h) / Math.max(normBox.w, normBox.h);

    // Composite confidence
    const confidence =
      squareness   * 0.15 +
      borderScore  * 0.25 +
      interiorScore * 0.35 +
      Math.min(tlDark * 3, 1) * 0.15 +
      Math.min(discrimination / 5, 1) * 0.10;

    if (confidence > bestConfidence) {
      bestConfidence = confidence;
      bestResult = {
        detected: true,
        confidence,
        box,          // bounding box in original (pre-rotation) image coords
        rawCorner,
        rotationsApplied,
        orientationLabel,
        debug: {
          totalComponents: components.length,
          candidates: candidates.length,
          otsuThreshold: otsuT,
          cornerScores,
        },
      };
    }
  }

  if (!bestResult) {
    return {
      detected: false,
      confidence: 0,
      debug: {
        totalComponents: components.length,
        candidates: candidates.length,
        otsuThreshold: otsuT,
        failReason: 'failed_validation',
      },
    };
  }

  return bestResult;
}
