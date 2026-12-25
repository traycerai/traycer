import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useRef } from "react";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  acknowledgeSettingsOpenIntent,
  armSettingsOpenIntent,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { useSettings } from "../../frame";

/** Opens Providers on one computer's own settings, not its environment's. */
export function useOpenProviders(hostId: string): () => void {
  const { open, environments } = useSettings();
  const { pick } = environments;
  const asked = useRef<number | null>(null);
  useFocusEffect(
    useCallback(() => {
      // Left unread when the page was closed before it loaded, the request
      // would steer the next, unrelated visit to Providers.
      if (asked.current !== null) acknowledgeSettingsOpenIntent(asked.current);
      asked.current = null;
    }, []),
  );
  return () => {
    // A pick made after the request drops its computer, so the page must find
    // this environment already picked.
    useSettingsEnvironmentPickStore.getState().setPick(pick);
    armSettingsOpenIntent({
      section: "providers",
      tab: "host-overrides",
      hostId,
      draft: null,
      resetToGeneral: false,
    });
    asked.current = useSettingsOpenIntentStore.getState().intent?.id ?? null;
    open("providers", null);
  };
}
