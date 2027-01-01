import { useEffect } from "react";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Keeps the iPhone's share extension on the signed-in person's choices
 * (`IRunnerHost.shareExtension`), since it sends while this app is closed.
 * Signed out it says nothing: the shell clears what it shared itself.
 */
export function useShareExtensionChoices(): void {
  const shareExtension = useRunnerHostOrNull()?.shareExtension ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const tracyEnabled = useSettingsStore((state) => state.tracyEnabled);
  const accountContext = useAccountContextStore(
    (state) => state.accountContext,
  );
  useEffect(() => {
    if (shareExtension === null || userId === null) return;
    void shareExtension.setChoices({ userId, tracyEnabled, accountContext });
  }, [accountContext, shareExtension, tracyEnabled, userId]);
}
