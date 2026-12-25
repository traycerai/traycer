import type {
  BrowserReopenTabHereRefusalReason,
  BrowserTabNativePlacement,
} from "@traycer/protocol/host/browser/contracts";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import type { BrowserReopenTabHere } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { useAppearance } from "../../appearance";
import { AppText, EmptyState } from "../../parts";

const REFUSALS: Record<BrowserReopenTabHereRefusalReason, string> = {
  not_owner: "Only the person who owns this browser can continue it here.",
  tab_not_found: "This tab is no longer open.",
  agent_busy_timeout:
    "An agent is still using this tab. Try again in a moment.",
  no_runtime: "This tab can't open here right now. Try again in a moment.",
};

/** A tab open in a desktop app, and the way to continue it on this phone. */
export function Elsewhere({
  sessionId,
  tabId,
  placement,
  reopen,
}: {
  sessionId: string;
  tabId: string;
  placement: BrowserTabNativePlacement | null;
  /** Null while the computer is out of reach. */
  reopen: BrowserReopenTabHere | null;
}) {
  const { colors } = useAppearance();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const device = placement?.deviceLabel?.trim();

  async function run(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (reopen === null) throw new Error("The computer is out of reach.");
      const outcome = await reopen(sessionId, tabId, null);
      if (!outcome.ok) setError(REFUSALS[outcome.reason]);
    } catch {
      setError("Connection lost. Try again once reconnected.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        styles.cover,
        { backgroundColor: colors.background },
      ]}
    >
      <EmptyState
        symbol="desktopcomputer"
        title={
          device
            ? `Open on ${device}`
            : "Open in the desktop app on another device"
        }
        detail="Continuing reloads the page."
        action={{
          label: "Continue on phone",
          busy,
          onPress: () =>
            Alert.alert(
              "Continue on phone?",
              "The page reloads here and stays here. Anything not saved on it is lost.",
              [
                { text: "Cancel", style: "cancel" },
                { text: "Reload and continue", onPress: () => void run() },
              ],
            ),
        }}
      >
        {error !== null && (
          <AppText kind="subhead" tone="error" accessibilityRole="alert">
            {error}
          </AppText>
        )}
      </EmptyState>
    </View>
  );
}

const styles = StyleSheet.create({ cover: { justifyContent: "center" } });
