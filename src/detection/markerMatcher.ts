import { RefObject } from 'react';
import type { Camera } from 'react-native-vision-camera';

export interface MarkerMatchResult {
  detected: boolean;
  markerName?: string;
  confidence: number;
}

// Dynamically added reference markers
export const PREDEFINED_MARKERS: { id: string; hash: string }[] = [];

function computePHash(bgraData: Uint8Array, width: number, height: number): string {
  const gridSize = 8;
  const blockW = width / gridSize;
  const blockH = height / gridSize;
  const blockAverages = new Float32Array(gridSize * gridSize);

  for (let gy = 0; gy < gridSize; gy++) {
    for (let gx = 0; gx < gridSize; gx++) {
      let sum = 0;
      let count = 0;
      const yStart = Math.floor(gy * blockH);
      const yEnd = Math.floor((gy + 1) * blockH);
      const xStart = Math.floor(gx * blockW);
      const xEnd = Math.floor((gx + 1) * blockW);

      for (let y = yStart; y < yEnd; y++) {
        for (let x = xStart; x < xEnd; x++) {
          const idx = (y * width + x) * 4;
          const b = bgraData[idx];
          const g = bgraData[idx + 1];
          const r = bgraData[idx + 2];
          // Luminance formula
          const gray = (r * 77 + g * 150 + b * 29) >> 8;
          sum += gray;
          count++;
        }
      }
      blockAverages[gy * gridSize + gx] = count > 0 ? sum / count : 0;
    }
  }

  const mean = blockAverages.reduce((acc, val) => acc + val, 0) / blockAverages.length;
  let hash = '';
  for (let i = 0; i < blockAverages.length; i++) {
    hash += blockAverages[i] >= mean ? '1' : '0';
  }
  return hash;
}

function hammingDistance(a: string, b: string): number {
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) dist++;
  }
  return dist;
}

export async function getSnapshotHash(cameraRef: RefObject<Camera>): Promise<string> {
  if (!cameraRef.current) throw new Error('Camera not ready');

  // Take snapshot
  const image = await cameraRef.current.takeSnapshot();
  
  // Resize to a tiny square for stable pHash calculation
  const smallImage = await image.resizeAsync(400, Math.floor(400 * image.height / image.width));
  const rawData = await smallImage.toRawPixelDataAsync();
  const bgraData = new Uint8Array(rawData.buffer);

  return computePHash(bgraData, rawData.width, rawData.height);
}

export async function detectMarkerFromSnapshot(cameraRef: RefObject<Camera>): Promise<MarkerMatchResult> {
  try {
    const imageHash = await getSnapshotHash(cameraRef);

    if (PREDEFINED_MARKERS.length === 0) {
       return { detected: false, confidence: 0 };
    }

    let bestDist = 64;
    let bestMatch = null;

    for (const marker of PREDEFINED_MARKERS) {
      const dist = hammingDistance(imageHash, marker.hash);
      if (dist < bestDist) {
        bestDist = dist;
        bestMatch = marker;
      }
    }

    // A distance <= 12 is considered a match for pHash
    const isMatch = bestDist <= 12;
    const confidence = Math.max(0, 100 - (bestDist / 64) * 100);

    return {
      detected: isMatch,
      markerName: isMatch && bestMatch ? bestMatch.id : undefined,
      confidence: isMatch ? parseFloat(confidence.toFixed(1)) : 0,
    };
  } catch (error) {
    console.error('Detection error:', error);
    return { detected: false, confidence: 0 };
  }
}
