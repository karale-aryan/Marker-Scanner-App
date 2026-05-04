/**
 * MarkerGridScreen.tsx
 *
 * Displays up to 20 detected Marker 1 captures in a 4-column grid.
 *
 * - Empty slots show a pulsing scanning indicator while collection is active
 * - Filled slots show the 300×300 grayscale extraction as a PNG image
 * - Confidence badge overlaid on each captured image
 * - "Collection complete" state with summary card
 */

import React, {memo, useCallback, useMemo} from 'react';
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import type {StoredMarker} from '../hooks/useMarkerStore';
import {MAX_MARKERS} from '../hooks/useMarkerStore';
import {grayToDataUri} from '../utils/grayToPng';

// ---------------------------------------------------------------------------
// Layout constants
// ---------------------------------------------------------------------------

const COLUMNS      = 4;
const SCREEN_WIDTH = Dimensions.get('window').width;
const CELL_SIZE    = Math.floor(SCREEN_WIDTH / COLUMNS); // exact 1/4 of screen
const IMAGE_SIZE   = CELL_SIZE - 4;                      // 2px gap each side

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface MarkerGridScreenProps {
  markers:  StoredMarker[];
  isFull:   boolean;
  onClear?: () => void;
  onBack?:  () => void;
}

// ---------------------------------------------------------------------------
// Empty-slot pulsing indicator
// ---------------------------------------------------------------------------

const PulsingSlot = memo(function PulsingSlot({index}: {index: number}) {
  const opacity = useSharedValue(0.25);

  React.useEffect(() => {
    // Stagger pulse so each slot animates at a slightly different phase
    const delay = index * 80;
    const timer = setTimeout(() => {
      opacity.value = withRepeat(
        withSequence(
          withTiming(0.8, {duration: 700, easing: Easing.inOut(Easing.sin)}),
          withTiming(0.25, {duration: 700, easing: Easing.inOut(Easing.sin)}),
        ),
        -1, // infinite
      );
    }, delay);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const style = useAnimatedStyle(() => ({opacity: opacity.value}));

  return (
    <View style={styles.cell}>
      <Animated.View style={[styles.emptySlot, style]}>
        <Text style={styles.slotNumber}>{String(index + 1).padStart(2, '0')}</Text>
        <ActivityIndicator size="small" color="#00F0FF" style={{marginTop: 6}} />
      </Animated.View>
    </View>
  );
});

// ---------------------------------------------------------------------------
// Filled image cell
// ---------------------------------------------------------------------------

const MarkerCell = memo(function MarkerCell({
  marker,
  onPress,
}: {
  marker:   StoredMarker;
  onPress?: (m: StoredMarker) => void;
}) {
  // Encode grayscale pixels → PNG data URI (memoised per marker id)
  const uri = useMemo(
    () => grayToDataUri(marker.image.data, marker.image.width, marker.image.height),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [marker.id],
  );

  const confidencePct = Math.round(marker.detection.confidence * 100);

  return (
    <Pressable
      style={styles.cell}
      onPress={() => onPress?.(marker)}
      android_ripple={{color: 'rgba(0,240,255,0.2)'}}>
      <View style={styles.filledSlot}>
        <Image
          source={{uri}}
          style={styles.markerImage}
          resizeMode="cover"
          fadeDuration={150}
        />
        {/* Confidence badge */}
        <View style={styles.confidenceBadge}>
          <Text style={styles.confidenceText}>{confidencePct}%</Text>
        </View>
        {/* Slot index badge */}
        <View style={styles.indexBadge}>
          <Text style={styles.indexText}>{marker.id}</Text>
        </View>
      </View>
    </Pressable>
  );
});

// ---------------------------------------------------------------------------
// Summary card (shown when isFull)
// ---------------------------------------------------------------------------

function SummaryCard({
  markers,
  onClear,
}: {
  markers: StoredMarker[];
  onClear?: () => void;
}) {
  const avgConf = markers.length > 0
    ? markers.reduce((s, m) => s + m.detection.confidence, 0) / markers.length
    : 0;

  return (
    <View style={styles.summaryCard}>
      <Text style={styles.summaryTitle}>✅ Collection Complete</Text>
      <View style={styles.summaryRow}>
        <SummaryStat label="Markers" value={`${markers.length}`} />
        <SummaryStat label="Avg confidence" value={`${(avgConf * 100).toFixed(0)}%`} />
        <SummaryStat label="Size each" value="300×300" />
      </View>
      {onClear && (
        <Pressable style={styles.clearBtn} onPress={onClear}>
          <Text style={styles.clearBtnText}>Clear & Rescan</Text>
        </Pressable>
      )}
    </View>
  );
}

function SummaryStat({label, value}: {label: string; value: string}) {
  return (
    <View style={styles.statBlock}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

function GridHeader({
  count,
  isFull,
  onBack,
}: {
  count:  number;
  isFull: boolean;
  onBack?: () => void;
}) {
  return (
    <View style={styles.header}>
      {onBack && (
        <Pressable onPress={onBack} style={styles.backBtn}>
          <Text style={styles.backBtnText}>‹</Text>
        </Pressable>
      )}
      <View style={{flex: 1}}>
        <Text style={styles.headerTitle}>Marker Collection</Text>
        <Text style={styles.headerSub}>
          {isFull
            ? `${MAX_MARKERS} / ${MAX_MARKERS} — complete`
            : `${count} / ${MAX_MARKERS} — scanning…`}
        </Text>
      </View>
      {/* Progress pill */}
      <View style={styles.progressPill}>
        <View
          style={[
            styles.progressFill,
            {width: `${(count / MAX_MARKERS) * 100}%`},
          ]}
        />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Main screen
// ---------------------------------------------------------------------------

export default function MarkerGridScreen({
  markers,
  isFull,
  onClear,
  onBack,
}: MarkerGridScreenProps) {
  // Build a fixed 20-slot array: filled slots have StoredMarker, empty = null
  const slots: (StoredMarker | null)[] = useMemo(() => {
    const arr: (StoredMarker | null)[] = [...markers];
    while (arr.length < MAX_MARKERS) {
      arr.push(null);
    }
    return arr;
  }, [markers]);

  const renderItem = useCallback(
    ({item, index}: {item: StoredMarker | null; index: number}) => {
      if (item) {
        return <MarkerCell marker={item} />;
      }
      // Empty slots only pulse while scanning
      if (!isFull) {
        return <PulsingSlot index={index} />;
      }
      // Unreachable when isFull (all 20 slots filled), but kept for safety
      return <View style={styles.cell} />;
    },
    [isFull],
  );

  return (
    <View style={styles.container}>
      <GridHeader count={markers.length} isFull={isFull} onBack={onBack} />

      {isFull && (
        <SummaryCard markers={markers} onClear={onClear} />
      )}

      <FlatList
        data={slots}
        keyExtractor={(_, i) => String(i)}
        renderItem={renderItem}
        numColumns={COLUMNS}
        contentContainerStyle={styles.grid}
        showsVerticalScrollIndicator={false}
        // Performance tuning for 20 fixed cells
        initialNumToRender={20}
        maxToRenderPerBatch={20}
        removeClippedSubviews={false}
        getItemLayout={(_, index) => ({
          length: CELL_SIZE,
          offset: CELL_SIZE * Math.floor(index / COLUMNS),
          index,
        })}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#09090F',
  },

  // ── Header ──────────────────────────────────────────────────────────────────
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'android' ? 16 : 52,
    paddingBottom: 12,
    backgroundColor: '#0F0F1A',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0,240,255,0.12)',
    gap: 12,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(0,240,255,0.12)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  backBtnText: {
    color: '#00F0FF',
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '300',
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
    fontFamily: Platform.OS === 'android' ? 'sans-serif-medium' : 'System',
  },
  headerSub: {
    color: '#6B7280',
    fontSize: 12,
    marginTop: 2,
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier New',
  },
  progressPill: {
    width: 56,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.1)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#00F0FF',
    borderRadius: 3,
  },

  // ── Summary card ────────────────────────────────────────────────────────────
  summaryCard: {
    margin: 12,
    backgroundColor: '#0F1A1F',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: 'rgba(0,240,255,0.2)',
  },
  summaryTitle: {
    color: '#00FF64',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 12,
    textAlign: 'center',
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginBottom: 14,
  },
  statBlock: {
    alignItems: 'center',
  },
  statValue: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
  },
  statLabel: {
    color: '#6B7280',
    fontSize: 11,
    marginTop: 2,
  },
  clearBtn: {
    backgroundColor: 'rgba(0,240,255,0.15)',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(0,240,255,0.3)',
  },
  clearBtnText: {
    color: '#00F0FF',
    fontSize: 14,
    fontWeight: '600',
  },

  // ── Grid ─────────────────────────────────────────────────────────────────────
  grid: {
    paddingBottom: 24,
  },

  // ── Cells ────────────────────────────────────────────────────────────────────
  cell: {
    width:  CELL_SIZE,
    height: CELL_SIZE,
    padding: 2,
  },

  // Empty scanning slot
  emptySlot: {
    flex: 1,
    backgroundColor: '#111827',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(0,240,255,0.15)',
    borderStyle: 'dashed',
    justifyContent: 'center',
    alignItems: 'center',
  },
  slotNumber: {
    color: 'rgba(0,240,255,0.4)',
    fontSize: 11,
    fontWeight: '600',
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier New',
  },

  // Filled image slot
  filledSlot: {
    flex: 1,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: '#000',
    borderWidth: 1,
    borderColor: 'rgba(0,240,255,0.25)',
  },
  markerImage: {
    width:  IMAGE_SIZE,
    height: IMAGE_SIZE,
  },
  confidenceBadge: {
    position:  'absolute',
    bottom: 3,
    right:  3,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  confidenceText: {
    color: '#00FF64',
    fontSize: 9,
    fontWeight: '700',
  },
  indexBadge: {
    position: 'absolute',
    top: 3,
    left: 3,
    backgroundColor: 'rgba(0,0,0,0.7)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  indexText: {
    color: '#9CA3AF',
    fontSize: 9,
    fontWeight: '600',
  },
});
