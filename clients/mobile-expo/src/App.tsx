import { useFonts } from "expo-font";
import { Figtree_400Regular } from "@expo-google-fonts/figtree/400Regular";
import { Figtree_500Medium } from "@expo-google-fonts/figtree/500Medium";
import { Figtree_600SemiBold } from "@expo-google-fonts/figtree/600SemiBold";
import { Figtree_700Bold } from "@expo-google-fonts/figtree/700Bold";
import { useEffect } from "react";
import { AppState } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { wakeHeldRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { Prototype } from "./ui/Prototype";
import { demo } from "./demo";
import { staging } from "./staging";

export function App() {
  const [loaded, error] = useFonts({
    Figtree_400Regular,
    Figtree_500Medium,
    Figtree_600SemiBold,
    Figtree_700Bold,
  });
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
  if (!loaded && !error) return null;
  return (
    <SafeAreaProvider>
      <Prototype client={staging} demo={demo} />
    </SafeAreaProvider>
  );
}
