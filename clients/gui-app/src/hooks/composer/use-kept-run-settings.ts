import { useState } from "react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { chatRunSettingsSeedKey } from "@/lib/composer/chat-run-settings";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import {
  selectEpicRunSettingsEntry,
  selectHostRunSettings,
  selectLastRunSettingsBeforeAccountPick,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";

/**
 * The stored settings a New bot box starts from on `hostId`: those last used
 * there or, on a host with none of its own, those the box showed on the host
 * before. The legacy tier has no host, so it fills only a box that has shown
 * nothing else, and only while the account has no last pick of its own.
 *
 * Call `keep` in the same render with the settings the box starts from, also
 * when they come from elsewhere. They are kept while the box is mounted, for
 * one account.
 */
export function useKeptRunSettings(
  epicId: string | null,
  hostId: string | null,
): {
  readonly settings: ChatRunSettings | null;
  readonly keep: (shown: ChatRunSettings | null) => void;
} {
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  const accountPick = useAccountLastPickStore((state) => state.pick);
  const lastUsed = useComposerRunSettingsStore(
    (state) =>
      (epicId === null
        ? null
        : selectEpicRunSettingsEntry(state, epicId, hostId)?.settings) ??
      selectLastRunSettingsBeforeAccountPick(state, hostId, accountPick),
  );
  const hostOwned = useComposerRunSettingsStore((state) =>
    selectHostRunSettings(state, epicId, hostId),
  );
  const [box, setBox] = useState<{
    readonly accountId: string | null;
    readonly shown: ChatRunSettings | null;
  }>({ accountId, shown: null });
  const kept = box.accountId === accountId ? box.shown : null;
  const showsLastUsed =
    kept === null ||
    chatRunSettingsSeedKey(kept) === chatRunSettingsSeedKey(lastUsed);
  return {
    settings: showsLastUsed ? lastUsed : (hostOwned ?? kept),
    keep: (shown) => {
      if (box.accountId !== accountId || box.shown !== shown)
        setBox({ accountId, shown });
    },
  };
}
