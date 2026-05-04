/**
 * useMarkerStore.ts
 *
 * Manages a capped, deduplicated collection of detected Marker 1 captures.
 *
 * Rules:
 *   - Max 20 entries (stops accepting new ones when full)
 *   - Duplicate images rejected via perceptual hash (8×8 block hash)
 *   - Each entry is immutable once stored
 *   - O(1) duplicate check via a Set of hash strings
 */

import {useCallback, useRef, useState} from 'react';
import type {ExtractionResult} from '../detection/markerExtractor';
import type {MarkerDetectionResult} from '../detection/markerDetector';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const MAX_MARKERS = 20;

/**
 * Minimum Hamming distance between two perceptual hashes to consider
 * two captures as DIFFERENT images. Lower = more aggressive deduplication.
 * Range: 0 (identical) to 64 (completely different).
 */
const HASH_SIMILARITY_THRESHOLD = 8;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StoredMarker {
  /** Auto-incremented ID */
  id: number;
  /** Wall-clock time of capture */
  capturedAt: number;
  /** The 300×300 extracted grayscale image */
  image: ExtractionResult['image'];
  /** Otsu threshold used during extraction */
  threshold: number;
  /** Detection metadata (confidence, orientation, box) */
  detection: MarkerDetectionResult;
  /** 64-char binary string used for deduplication */
  pHash: string;
}

export interface MarkerStoreState {
  markers: StoredMarker[];
  isFull:  boolean;
  count:   number;
}

export interface MarkerStoreActions {
  /**
   * Attempt to add a new marker capture.
   * @returns 'added' | 'duplicate' | 'full'
   */
  addMarker: (
    extraction:  ExtractionResult,
    detection:   MarkerDetectionResult,
  ) => 'added' | 'duplicate' | 'full';
  /** Remove all stored markers and reset the store. */
  clear: () => void;
  /** Remove a single marker by its id. */
  remove: (id: number) => void;
}

// ---------------------------------------------------------------------------
// Perceptual hash (8×8 block hash — "pHash lite")
// ---------------------------------------------------------------------------

/**
 * Computes a 64-character binary string ("010110...") from a grayscale image.
 *
 * Algorithm:
 *   1. Average-pool the 300×300 image into an 8×8 grid (64 blocks)
 *   2. Compute the mean luminance of all 64 block averages
 *   3. Each bit = 1 if block average > global mean, else 0
 *
 * Two images are "the same" if their hashes differ by fewer than
 * HASH_SIMILARITY_THRESHOLD bits (Hamming distance).
 *
 * This runs synchronously on the JS thread in ~1 ms for a 300×300 image.
 */
export function computePHash(
  data:   Uint8Array,
  width:  number,
  height: number,
  gridSize: number = 8,
): string {
  const blockW = width  / gridSize;
  const blockH = height / gridSize;
  const blockAverages = new Float32Array(gridSize * gridSize);

  // Compute average luminance for each grid block
  for (let gy = 0; gy < gridSize; gy++) {
    for (let gx = 0; gx < gridSize; gx++) {
      let sum = 0;
      let count = 0;

      const yStart = Math.round(gy * blockH);
      const yEnd   = Math.round((gy + 1) * blockH);
      const xStart = Math.round(gx * blockW);
      const xEnd   = Math.round((gx + 1) * blockW);

      for (let y = yStart; y < yEnd; y++) {
        for (let x = xStart; x < xEnd; x++) {
          sum += data[y * width + x];
          count++;
        }
      }

      blockAverages[gy * gridSize + gx] = count > 0 ? sum / count : 0;
    }
  }

  // Global mean of block averages
  let totalSum = 0;
  for (let i = 0; i < blockAverages.length; i++) {
    totalSum += blockAverages[i];
  }
  const mean = totalSum / blockAverages.length;

  // Build binary hash string
  let hash = '';
  for (let i = 0; i < blockAverages.length; i++) {
    hash += blockAverages[i] >= mean ? '1' : '0';
  }

  return hash; // e.g. "0110100110110010..."
}

/**
 * Computes Hamming distance between two same-length binary hash strings.
 * O(n) where n = hash length (64).
 */
export function hammingDistance(a: string, b: string): number {
  let dist = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) {
      dist++;
    }
  }
  return dist;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useMarkerStore(): MarkerStoreState & MarkerStoreActions {
  const [markers, setMarkers] = useState<StoredMarker[]>([]);

  // O(1) exact-hash lookup for obvious duplicates
  const hashSetRef = useRef<Set<string>>(new Set());

  // Monotonic ID counter — never resets even after clear()
  const nextIdRef = useRef(1);

  // ---------------------------------------------------------------------------
  // addMarker
  // ---------------------------------------------------------------------------
  const addMarker = useCallback(
    (
      extraction: ExtractionResult,
      detection:  MarkerDetectionResult,
    ): 'added' | 'duplicate' | 'full' => {
      // Reject if store is already full — no state update needed
      if (markers.length >= MAX_MARKERS) {
        return 'full';
      }

      const {image, threshold} = extraction;

      // Compute perceptual hash of this capture
      const pHash = computePHash(image.data, image.width, image.height);

      // ── Fast exact-duplicate check (O(1)) ───────────────────────────────
      if (hashSetRef.current.has(pHash)) {
        return 'duplicate';
      }

      // ── Fuzzy near-duplicate check (O(n) where n = stored count) ────────
      // Compares Hamming distance against every stored hash.
      // With MAX_MARKERS = 20 and hash length = 64, this is at most 1280 ops.
      for (const stored of hashSetRef.current) {
        if (hammingDistance(pHash, stored) < HASH_SIMILARITY_THRESHOLD) {
          return 'duplicate';
        }
      }

      // ── Accept and store ─────────────────────────────────────────────────
      const entry: StoredMarker = {
        id:          nextIdRef.current++,
        capturedAt:  Date.now(),
        image,
        threshold,
        detection,
        pHash,
      };

      hashSetRef.current.add(pHash);

      setMarkers(prev => {
        // Double-check capacity inside the setState callback (race safety)
        if (prev.length >= MAX_MARKERS) {
          return prev;
        }
        return [...prev, entry];
      });

      return 'added';
    },
    // markers.length must be a dep so the 'full' guard stays current
    [markers.length],
  );

  // ---------------------------------------------------------------------------
  // clear
  // ---------------------------------------------------------------------------
  const clear = useCallback(() => {
    hashSetRef.current.clear();
    setMarkers([]);
  }, []);

  // ---------------------------------------------------------------------------
  // remove
  // ---------------------------------------------------------------------------
  const remove = useCallback((id: number) => {
    setMarkers(prev => {
      const removed = prev.find(m => m.id === id);
      if (removed) {
        hashSetRef.current.delete(removed.pHash);
      }
      return prev.filter(m => m.id !== id);
    });
  }, []);

  // ---------------------------------------------------------------------------
  // Derived state
  // ---------------------------------------------------------------------------
  return {
    markers,
    isFull:  markers.length >= MAX_MARKERS,
    count:   markers.length,
    addMarker,
    clear,
    remove,
  };
}
