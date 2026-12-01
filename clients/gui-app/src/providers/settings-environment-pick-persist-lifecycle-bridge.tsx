import { useCallback, type ReactNode } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useDesktopWindowId } from "@/lib/windows/desktop-window-id";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/** Drops the window's pick for an account that has none saved, as an act. */
function clearPick(): void {
  useSettingsEnvironmentPickStore.setState((state) => ({
    pick: null,
    acts: state.acts + 1,
  }));
}

/**
 * Binds this window's Settings ▸ Environment pick to the signed-in account:
 * on sign-in it restores the pick this window saved for that account, on a
 * switch the new account's (or none), and on sign-out it forgets it. A pick
 * names an account's computers and teams, so it is never applied under
 * another. Not `retargetPersistedStore`: that resets the whole store, and the
 * act count and default pick are this window's, not the account's.
 */
export function SettingsEnvironmentPickPersistLifecycleBridge(): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const desktopWindowId = useDesktopWindowId();

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      const windowId = desktopWindowId ?? browserTabId();
      const { persist } = useSettingsEnvironmentPickStore;
      if (
        transition.kind === "signedIn" ||
        transition.kind === "userSwitched"
      ) {
        const name = settingsEnvironmentPickKey(transition.userId, windowId);
        persist.setOptions({ name });
        if (window.localStorage.getItem(name) === null) {
          clearPick();
          return;
        }
        void persist.rehydrate();
        return;
      }
      persist.clearStorage();
      persist.setOptions({ name: settingsEnvironmentPickKey(null, windowId) });
      clearPick();
    },
    [desktopWindowId],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  return null;
}
