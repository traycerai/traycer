import { useEffect, useMemo } from "react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ShareChoices } from "@traycer-clients/shared/platform/runner-host";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hostIdOfKey } from "@/stores/composer/composer-run-settings-persisted";
import {
  selectEpicRunSettingsEntry,
  selectGlobalLastRunSettings,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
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
  const tracySettings = useTracySettings(userId);
  useEffect(() => {
    if (shareExtension === null || userId === null) return;
    void shareExtension.setChoices({
      userId,
      tracyEnabled,
      accountContext,
      tracySettings,
    });
  }, [accountContext, shareExtension, tracyEnabled, tracySettings, userId]);
}

/** What Tracy's composer starts from on each computer before a first message. */
function useTracySettings(
  userId: string | null,
): ShareChoices["tracySettings"] {
  const byEpicHost = useComposerRunSettingsStore(
    (state) => state.epicRunSettingsByEpicHost,
  );
  const legacyByEpic = useComposerRunSettingsStore(
    (state) => state.legacyEpicRunSettingsByEpicId,
  );
  const byHost = useComposerRunSettingsStore(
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
    const state = {
      epicRunSettingsByEpicHost: byEpicHost,
      legacyEpicRunSettingsByEpicId: legacyByEpic,
      globalLastRunSettingsByHostId: byHost,
      legacyGlobalLastRunSettings: legacy,
    };
    const remembered = (hostId: string | null): ChatRunSettings | null =>
      (userId === null
        ? null
        : selectEpicRunSettingsEntry(state, assistantTaskIdFor(userId), hostId)
            ?.settings) ?? selectGlobalLastRunSettings(state, hostId);
    const hostIds = new Set([
      ...Object.keys(byHost),
      ...Object.keys(byEpicHost).flatMap((key) => hostIdOfKey(key) ?? []),
    ]);
    const byHostId: Record<string, ChatRunSettings> = {};
    for (const hostId of hostIds) {
      const settings = remembered(hostId);
      if (settings !== null) byHostId[hostId] = settings;
    }
    return {
      byHostId,
      // Without a model it is not a choice yet: the composer asks the computer.
      other:
        remembered(null) ?? (defaults.model.length === 0 ? null : defaults),
    };
  }, [
    byEpicHost,
    byHost,
    legacy,
    legacyByEpic,
    permission,
    reasoning,
    selection,
    serviceTier,
    userId,
  ]);
}
