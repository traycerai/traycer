import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { messageAccountHint } from "@/lib/traycer-accounts/traycer-account-hint";
import {
  settingsOnShownAccount,
  type TraycerAccounts,
} from "@/lib/traycer-accounts/traycer-accounts";

/**
 * Who pays for what goes into a chat past its message box: the account the box
 * shows, so the two never charge different ones.
 */
export interface ShownPayer {
  /** `settings` naming that account; `null` while it is not known. */
  readonly onShownAccount: (
    settings: ChatRunSettings,
  ) => ChatRunSettings | null;
  /** Why a message on `settings` waits for its account; `null` when it goes. */
  readonly accountRefusal: (settings: ChatRunSettings) => string | null;
}

export function shownPayer(accounts: TraycerAccounts): ShownPayer {
  return {
    onShownAccount: (settings) => settingsOnShownAccount(settings, accounts),
    accountRefusal: (settings) => messageAccountHint(settings, accounts),
  };
}
