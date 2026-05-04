import React, { useRef, useState, useEffect } from 'react';
import { StyleSheet, Text, View, TouchableOpacity, ActivityIndicator, Vibration } from 'react-native';
import { Camera, useCameraDevice, useCameraPermission } from 'react-native-vision-camera';
import { detectMarkerFromSnapshot, getSnapshotHash, PREDEFINED_MARKERS, MarkerMatchResult } from '../detection/markerMatcher';

export default function CameraScreen() {
  const device = useCameraDevice('back');
  const { hasPermission, requestPermission } = useCameraPermission();
  const cameraRef = useRef<Camera>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [result, setResult] = useState<MarkerMatchResult | null>(null);
  const [registeredCount, setRegisteredCount] = useState(0);

  useEffect(() => {
    if (!hasPermission) requestPermission();
  }, [hasPermission]);

  const handleRegister = async () => {
    if (!cameraRef.current || isProcessing) return;
    try {
      setIsProcessing(true);
      setResult(null);

      // Get hash of whatever the camera is pointing at
      const hash = await getSnapshotHash(cameraRef);
      const newMarkerName = `Pattern ${registeredCount + 1}`;
      
      // Add it to our runtime database
      PREDEFINED_MARKERS.push({ id: newMarkerName, hash });
      setRegisteredCount(PREDEFINED_MARKERS.length);

      Vibration.vibrate(50);
      setResult({ detected: true, markerName: `Registered: ${newMarkerName}`, confidence: 100 });
      setTimeout(() => setResult(null), 2000);
    } catch (e) {
      console.error('Failed to register pattern', e);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleScan = async () => {
    if (!cameraRef.current || isProcessing) return;
    if (registeredCount === 0) {
      setResult({ detected: false, markerName: 'Register a pattern first!', confidence: 0 });
      return;
    }

    try {
      setIsProcessing(true);
      setResult(null);

      const matchResult = await detectMarkerFromSnapshot(cameraRef);
      setResult(matchResult);

      if (matchResult.detected) {
        Vibration.vibrate(100);
      }
    } catch (e) {
      console.error('Failed to process snapshot', e);
    } finally {
      setIsProcessing(false);
    }
  };

  if (!hasPermission || !device) {
    return <View style={styles.container}><Text style={{color:'white'}}>No Camera Access</Text></View>;
  }

  return (
    <View style={styles.container}>
      <Camera
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        device={device}
        isActive={!isProcessing}
        photo={false}
      />

      {/* Target Guide Overlay */}
      <View style={styles.overlay} pointerEvents="none">
        <View style={styles.targetBox} />
      </View>

      {/* Database Count */}
      <View style={styles.badge}>
        <Text style={styles.badgeText}>Registered Patterns: {registeredCount}</Text>
      </View>

      {/* Results Display */}
      {result && (
        <View style={[styles.resultBanner, result.detected ? styles.success : styles.failure]}>
          <Text style={styles.resultText}>
            {result.detected ? (result.markerName?.startsWith('Registered') ? result.markerName : `Marker Detected: ${result.markerName}`) : (result.markerName || 'No Marker Detected')}
          </Text>
          {result.detected && !result.markerName?.startsWith('Registered') && (
            <Text style={styles.confidenceText}>Confidence: {result.confidence}%</Text>
          )}
        </View>
      )}

      {/* Action Buttons */}
      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.registerButton, isProcessing && styles.disabledButton]}
          onPress={handleRegister}
          disabled={isProcessing}
        >
          <Text style={styles.buttonText}>1. Register Pattern</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.scanButton, (isProcessing || registeredCount === 0) && styles.disabledButton]}
          onPress={handleScan}
          disabled={isProcessing || registeredCount === 0}
        >
          {isProcessing ? (
            <ActivityIndicator color="#000" />
          ) : (
            <Text style={styles.buttonText}>2. Scan Match</Text>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000', justifyContent: 'center', alignItems: 'center' },
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center' },
  targetBox: { width: 250, height: 250, borderWidth: 2, borderColor: 'rgba(255,255,255,0.5)', borderRadius: 12 },
  badge: {
    position: 'absolute', top: 20, left: 20,
    backgroundColor: 'rgba(0,0,0,0.7)', paddingHorizontal: 12, paddingVertical: 6,
    borderRadius: 8, borderWidth: 1, borderColor: '#00F0FF'
  },
  badgeText: { color: '#00F0FF', fontWeight: 'bold' },
  resultBanner: {
    position: 'absolute', top: 70, left: 20, right: 20,
    padding: 16, borderRadius: 12, alignItems: 'center',
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 4, elevation: 5,
  },
  success: { backgroundColor: 'rgba(0, 200, 100, 0.9)' },
  failure: { backgroundColor: 'rgba(200, 50, 50, 0.9)' },
  resultText: { color: '#FFF', fontSize: 18, fontWeight: 'bold' },
  confidenceText: { color: '#FFF', fontSize: 14, marginTop: 4 },
  footer: { position: 'absolute', bottom: 40, width: '100%', flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center' },
  registerButton: {
    backgroundColor: '#FF3B5C', paddingVertical: 16, paddingHorizontal: 20,
    borderRadius: 30, elevation: 4,
  },
  scanButton: {
    backgroundColor: '#00F0FF', paddingVertical: 16, paddingHorizontal: 20,
    borderRadius: 30, elevation: 4,
  },
  disabledButton: { backgroundColor: '#555' },
  buttonText: { color: '#000', fontSize: 16, fontWeight: 'bold' },
});
