import { useEffect, useMemo } from "react";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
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
  const runSettings = useFirstRunSettings();
  useEffect(() => {
    if (shareExtension === null || userId === null) return;
    void shareExtension.setChoices({
      userId,
      tracyEnabled,
      accountContext,
      runSettings,
    });
  }, [accountContext, runSettings, shareExtension, tracyEnabled, userId]);
}

/** What an unused chat's composer starts from: the last used, then the default. */
function useFirstRunSettings() {
  const byHostId = useComposerRunSettingsStore(
    (state) => state.globalLastRunSettingsByHostId,
  );
  const legacy = useComposerRunSettingsStore(
    (state) => state.legacyGlobalLastRunSettings,
  );
  const selection = useSettingsStore((state) => state.defaultSelection);
  const permission = useSettingsStore((state) => state.defaultPermission);
  const reasoning = useSettingsStore((state) => state.defaultReasoning);
  const serviceTier = useSettingsStore((state) => state.defaultServiceTier);
  return useMemo(() => {
    const defaults = buildChatRunSettings({
      selection,
      permission,
      reasoning,
      serviceTier,
      ultracode: false,
    });
    return {
      byHostId,
      // Without a model it is not a choice yet: the composer asks the computer.
      other: legacy ?? (defaults.model.length === 0 ? null : defaults),
    };
  }, [byHostId, legacy, permission, reasoning, selection, serviceTier]);
}
