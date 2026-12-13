import { useEffect } from "react";
import { AppState } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { wakeHeldRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { Prototype } from "./ui/Prototype";
import { demo } from "./demo";
import { staging } from "./staging";

export function App() {
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active")
        wakeHeldRemoteSessions("wake-foreground", {
          probeFirst: true,
          wakeProbe: null,
        });
    });
    return () => subscription.remove();
  }, []);
  return (
    <SafeAreaProvider>
      <Prototype client={staging} demo={demo} />
    </SafeAreaProvider>
  );
}
