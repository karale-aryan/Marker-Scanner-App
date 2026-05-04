/**
 * perfConfig.ts
 *
 * Single source of truth for all performance-related constants.
 * Tune these values based on your target device's benchmark results.
 *
 * Profiling targets:
 *   Worklet (camera thread) :  < 15 ms  per accepted frame
 *   JS detection pipeline   :  < 80 ms  per frame
 *   PNG encode (deferred)   :  < 300 ms (runs after detection, off critical path)
 *   End-to-end (detect+store):  < 400 ms per captured marker
 */

// ---------------------------------------------------------------------------
// Worklet — frame throttle
// ---------------------------------------------------------------------------

/**
 * Minimum ms between frames sent to the JS thread when a marker IS detected
 * in the previous frame. Lower = more responsive tracking.
 */
export const FRAME_INTERVAL_ACTIVE_MS = 150; // ~6 fps

/**
 * Minimum ms between frames when NO marker has been detected for
 * BACKOFF_AFTER_MISSES consecutive frames. Saves CPU during idle scanning.
 */
export const FRAME_INTERVAL_IDLE_MS = 400; // ~2.5 fps

/**
 * Number of consecutive missed detections before switching to idle rate.
 */
export const BACKOFF_AFTER_MISSES = 8;

// ---------------------------------------------------------------------------
// Worklet — resolution
// ---------------------------------------------------------------------------

/**
 * Width of the downsampled grayscale image used for DETECTION.
 * Smaller = faster BFS, fewer pixels to score.
 * Recommended range: 120–240. Below 120, small markers lose definition.
 */
export const DETECT_WIDTH = 160; // 160×120 ≈ 19 200 pixels → fast BFS

/**
 * Width used for EXTRACTION (cropping + background removal).
 * Only used after a positive detection — not on the critical path.
 */
export const EXTRACT_WIDTH = 320; // 320×240 ≈ 76 800 pixels

// ---------------------------------------------------------------------------
// Detection — fast pre-filter
// ---------------------------------------------------------------------------

/**
 * Minimum fraction of dark pixels in the whole image.
 * If fewer dark pixels than this, there can be no large dark-bordered marker.
 * Lets us skip Otsu + BFS entirely on bright/empty frames.
 */
export const MIN_GLOBAL_DARK_RATIO = 0.04; // 4%

/**
 * Maximum fraction of dark pixels.
 * If the whole frame is nearly black (lens cover, very dark room),
 * detection would produce noise — skip it.
 */
export const MAX_GLOBAL_DARK_RATIO = 0.80; // 80%

/**
 * Max pixels a single BFS component may grow to before it is abandoned.
 * Prevents O(n) blowup on whole-frame dark backgrounds.
 * Set to roughly (DETECT_WIDTH × DETECT_HEIGHT × 0.6).
 */
export const MAX_COMPONENT_PIXELS = Math.round(160 * 120 * 0.60); // ~11 500

// ---------------------------------------------------------------------------
// Detection — sampling strides
// ---------------------------------------------------------------------------

/**
 * Pixel stride used when sampling border/interior/corner regions.
 * 1 = every pixel, 2 = every other pixel (current), 3 = every third.
 * Increase to 3 on low-end devices; decrease to 1 for higher accuracy.
 */
export const SCORE_SAMPLE_STRIDE = 2;

// ---------------------------------------------------------------------------
// Dedup / store
// ---------------------------------------------------------------------------

/**
 * Minimum confidence score required before a detection is extracted and
 * offered to the marker store. Rejects weak positives before heavy PNG work.
 */
export const MIN_STORE_CONFIDENCE = 0.60;

// ---------------------------------------------------------------------------
// PNG encoding
// ---------------------------------------------------------------------------

/**
 * Delay (ms) before PNG encoding runs after a successful detection.
 * 0 = next event-loop tick. Keeps the detection result visible immediately
 * while encoding runs asynchronously.
 */
export const PNG_ENCODE_DEFER_MS = 0;
