import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { AppState, Settings } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import {
  initialWindowMetrics,
  SafeAreaProvider,
} from "react-native-safe-area-context";
import type { Client } from "./client";
import { setAppPresent } from "./live/presence";
import { AppearanceProvider } from "./ui/appearance";
import { AuthGate } from "./ui/auth/AuthGate";
import { Workspace } from "./ui/Workspace";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const loadSample = async () => (await import("./live/sample/entry")).sample;
/** Loaded when it is opened, so that no other launch waits for it. */
const sample: Client = {
  // `-LabStress 1` launches the performance workspace.
  opensAtStart: (Settings.get("LabStress") ?? null) !== null,
  restore: async () => (await loadSample()).restore(),
  signIn: async (showCode, signal) =>
    (await loadSample()).signIn(showCode, signal),
};

export function App() {
  useEffect(() => SplashScreen.hide(), []);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setAppPresent(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  return (
    <GestureHandlerRootView>
      <KeyboardProvider>
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
          <AppearanceProvider>
            <AuthGate demo={sample}>
              {(session) => <Workspace {...session} />}
            </AuthGate>
          </AppearanceProvider>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
