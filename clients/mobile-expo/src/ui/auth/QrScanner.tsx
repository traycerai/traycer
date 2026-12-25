import { Camera, CameraView } from "expo-camera";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import Svg, { Path, Rect } from "react-native-svg";
import { CopyDetails } from "../../native/diagnostics/CopyDetails";
import { recordStep } from "../../native/diagnostics/record";
import { haptic, Symbol } from "../shell/controls";
import {
  AuthButton,
  Copy,
  paper,
  quiet,
  RoundButton,
  TextButton,
} from "./controls";

export type ScanResult =
  | { readonly kind: "scanned"; readonly text: string }
  | { readonly kind: "manual" | "failed" | "canceled" };

/** The camera has this long to show a picture. */
const CAMERA_START_MS = 6000;

/** Full-screen camera. `onExit` runs once, after it has left the screen. */
export function QrScanner({
  onExit,
}: {
  onExit: (result: ScanResult) => void;
}) {
  const [result, setResult] = useState<ScanResult | null>(null);
  // iOS refuses to present the code sheet while this is still leaving.
  useEffect(() => {
    if (result !== null && Platform.OS !== "ios") onExit(result);
  }, [result, onExit]);
  const finish = useCallback(
    (next: ScanResult) => setResult((done) => done ?? next),
    [],
  );
  return (
    <Modal
      visible={result === null}
      animationType="slide"
      onDismiss={() => {
        if (result !== null) onExit(result);
      }}
      onRequestClose={() => finish({ kind: "canceled" })}
    >
      <SafeAreaProvider>
        <Scanner finish={finish} />
      </SafeAreaProvider>
    </Modal>
  );
}

function Scanner({ finish }: { finish: (result: ScanResult) => void }) {
  const insets = useSafeAreaInsets();
  const [permission, setPermission] = useState<"asking" | "granted" | "denied">(
    "asking",
  );
  const [ready, setReady] = useState(false);
  const [torch, setTorch] = useState(false);
  const seen = useRef(false);
  const camera = useRef<CameraView>(null);
  const fail = useCallback(
    (reason: string) => {
      recordStep("Camera", reason);
      finish({ kind: "failed" });
    },
    [finish],
  );

  useEffect(() => {
    let live = true;
    const read = (request: Promise<{ granted: boolean }>) =>
      request.then(
        ({ granted }) => {
          if (live) setPermission(granted ? "granted" : "denied");
        },
        () => {
          if (live) fail("the permission could not be read");
        },
      );
    void read(Camera.requestCameraPermissionsAsync());
    // The person may have come back from Settings.
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") void read(Camera.getCameraPermissionsAsync());
    });
    return () => {
      live = false;
      listener.remove();
    };
  }, [fail]);

  useEffect(() => {
    if (permission !== "granted" || ready) return;
    const timer = setTimeout(() => fail("no picture in time"), CAMERA_START_MS);
    return () => clearTimeout(timer);
  }, [permission, ready, fail]);

  // iOS calls a view with no camera behind it ready too, and reports no error.
  async function start(): Promise<void> {
    if (Platform.OS === "ios") {
      const lenses = await camera.current?.getAvailableLensesAsync();
      if (lenses?.length === 0) {
        fail("this phone has no camera");
        return;
      }
    }
    setReady(true);
  }

  if (permission === "denied")
    return (
      <View
        style={[
          styles.page,
          styles.denied,
          { paddingTop: insets.top, paddingBottom: insets.bottom + 16 },
        ]}
      >
        <CloseButton top={insets.top} finish={finish} />
        <View style={styles.reason}>
          <Symbol name="camera" size={44} weight="light" color={quiet} />
          <Copy kind="title" color={paper} style={styles.center}>
            Camera access is off
          </Copy>
          <Copy kind="body" color={quiet} style={styles.center}>
            Enter the code manually, or allow camera access in Settings.
          </Copy>
        </View>
        <View style={styles.actions}>
          <AuthButton
            label="Open Settings"
            symbol={null}
            prominent
            busy={false}
            disabled={false}
            onPress={() => void Linking.openSettings()}
          />
          <AuthButton
            label="Enter code manually"
            symbol={null}
            prominent={false}
            busy={false}
            disabled={false}
            onPress={() => finish({ kind: "manual" })}
          />
          <CopyDetails problem="Camera access is off" color={quiet} />
        </View>
      </View>
    );

  return (
    <View style={styles.page}>
      {permission === "granted" && (
        <CameraView
          ref={camera}
          style={StyleSheet.absoluteFill}
          facing="back"
          enableTorch={torch}
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={({ data }) => {
            if (seen.current || data === "") return;
            seen.current = true;
            haptic("success");
            finish({ kind: "scanned", text: data });
          }}
          onCameraReady={() => {
            start().catch(() => fail("the lenses could not be read"));
          }}
          onMountError={({ message }) => fail(message)}
        />
      )}
      {ready ? (
        <Viewfinder />
      ) : (
        <View style={[StyleSheet.absoluteFill, styles.waiting]}>
          <ActivityIndicator color={paper} />
        </View>
      )}
      <CloseButton top={insets.top} finish={finish} />
      {ready && (
        <View style={[styles.corner, { top: insets.top + 8, right: 12 }]}>
          <RoundButton
            symbol={torch ? "flashlight.on.fill" : "flashlight.off.fill"}
            label={torch ? "Turn off flashlight" : "Turn on flashlight"}
            onPress={() => setTorch(!torch)}
          />
        </View>
      )}
      <View style={[styles.foot, { paddingBottom: insets.bottom + 8 }]}>
        <Copy kind="title" color={paper} style={styles.center}>
          Scan QR code
        </Copy>
        <Copy kind="subhead" color={paper} style={styles.center}>
          On your desktop, open Settings → Link mobile app.
        </Copy>
        <TextButton
          label="Enter code manually"
          onPress={() => finish({ kind: "manual" })}
        />
      </View>
    </View>
  );
}

function CloseButton({
  top,
  finish,
}: {
  top: number;
  finish: (result: ScanResult) => void;
}) {
  return (
    <View style={[styles.corner, { top: top + 8, left: 12 }]}>
      <RoundButton
        symbol="xmark"
        label="Close"
        onPress={() => finish({ kind: "canceled" })}
      />
    </View>
  );
}

/** Dims everything but the square to aim with. */
function Viewfinder() {
  const { width, height } = useWindowDimensions();
  const side = Math.min(width * 0.68, height * 0.42, 320);
  const x = (width - side) / 2;
  const y = (height - side) * 0.42;
  const r = 28;
  const hole =
    `M${x + r} ${y}h${side - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${side - 2 * r}` +
    `a${r} ${r} 0 0 1 ${-r} ${r}h${-(side - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}` +
    `v${-(side - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width={width} height={height}>
        <Path
          d={`M0 0h${width}v${height}h${-width}z${hole}`}
          fill="#000"
          fillOpacity={0.5}
          fillRule="evenodd"
        />
        <Rect
          x={x}
          y={y}
          width={side}
          height={side}
          rx={r}
          fill="none"
          stroke={paper}
          strokeWidth={3}
        />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#000" },
  denied: { justifyContent: "flex-end" },
  reason: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 32,
  },
  actions: { gap: 12, paddingHorizontal: 20 },
  center: { textAlign: "center" },
  waiting: { alignItems: "center", justifyContent: "center" },
  corner: { position: "absolute" },
  foot: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 32,
  },
});
