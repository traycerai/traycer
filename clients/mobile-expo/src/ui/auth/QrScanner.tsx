import { Camera, CameraView } from "expo-camera";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ground } from "./Brand";

type ScanResult =
  | { kind: "scanned"; data: string }
  | { kind: "manual" | "denied" | "failed" | "cancel" };

export function QrScanner({
  onExit,
}: {
  onExit: (result: ScanResult) => void;
}) {
  const [granted, setGranted] = useState(false);
  const [ready, setReady] = useState(false);
  const done = useRef(false);
  const permission = useRef<Promise<{ granted: boolean }> | null>(null);

  const finish = useCallback(
    (result: ScanResult) => {
      if (done.current) return;
      done.current = true;
      onExit(result);
    },
    [onExit],
  );

  useEffect(() => {
    let active = true;
    permission.current ??= Camera.requestCameraPermissionsAsync();
    void permission.current.then(
      (result) => {
        if (!active || done.current) return;
        if (result.granted) setGranted(true);
        else finish({ kind: "denied" });
      },
      () => {
        if (active) finish({ kind: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [finish]);

  useEffect(() => {
    if (!granted || ready) return;
    // A simulator can mount an empty preview without reporting a camera error.
    const timer = setTimeout(() => finish({ kind: "failed" }), 6000);
    return () => clearTimeout(timer);
  }, [granted, ready, finish]);

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={() => finish({ kind: "cancel" })}
    >
      <View style={styles.page}>
        {granted && (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => finish({ kind: "scanned", data })}
            onCameraReady={() => setReady(true)}
            onAvailableLensesChanged={({ lenses }) => {
              if (lenses.length === 0) finish({ kind: "failed" });
            }}
            onMountError={() => finish({ kind: "failed" })}
          />
        )}
        <SafeAreaView style={styles.content}>
          <View style={styles.band}>
            <Text style={styles.title} accessibilityRole="header">
              Scan QR code
            </Text>
            <Text style={styles.caption}>
              On your desktop, open Settings → Link mobile app.
            </Text>
          </View>
          {ready ? (
            <View pointerEvents="none" style={styles.target} />
          ) : (
            <ActivityIndicator color="white" />
          )}
          <View style={styles.band}>
            <Pressable
              accessibilityRole="button"
              onPress={() => finish({ kind: "manual" })}
            >
              <Text style={styles.action}>Enter code manually</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => finish({ kind: "cancel" })}
            >
              <Text style={styles.action}>Cancel</Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: ground },
  content: { flex: 1, justifyContent: "space-between", alignItems: "center" },
  band: {
    backgroundColor: "rgba(9,9,11,.8)",
    padding: 12,
    width: "100%",
    alignItems: "center",
    gap: 6,
  },
  title: { fontSize: 20, color: "#fff", fontFamily: "Figtree_600SemiBold" },
  caption: {
    fontSize: 14,
    color: "#fff",
    fontFamily: "Figtree_400Regular",
    textAlign: "center",
  },
  target: {
    width: "65%",
    aspectRatio: 1,
    maxHeight: "55%",
    borderRadius: 24,
    borderWidth: 2,
    borderColor: "#fff",
  },
  action: {
    color: "white",
    padding: 12,
    fontSize: 16,
    fontFamily: "Figtree_500Medium",
  },
});
