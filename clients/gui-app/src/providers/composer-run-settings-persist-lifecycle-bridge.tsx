import { useCallback, type ReactNode } from "react";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { composerRunSettingsKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { clearAndResetPersistedStore } from "@/lib/persist/zustand-persist-lifecycle";
import { retargetAccountPreferenceStore } from "@/lib/persist/account-preference-lifecycle";

export interface ComposerRunSettingsPersistLifecycleBridgeProps {
  readonly children: ReactNode;
}

export function ComposerRunSettingsPersistLifecycleBridge(
  props: ComposerRunSettingsPersistLifecycleBridgeProps,
): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // Only to name the pre-userId key for one-time adoption; NOT an identity.
  const legacyEmail = useAuthStore((state) => state.profile?.email ?? null);

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      if (
        transition.kind === "signedIn" ||
        transition.kind === "userSwitched"
      ) {
        retargetAccountPreferenceStore({
          store: useComposerRunSettingsStore,
          name: composerRunSettingsKey(transition.userId),
          // Never the anonymous bucket: a null email must not adopt shared state into an account.
          legacyName:
            legacyEmail === null ? null : composerRunSettingsKey(legacyEmail),
        });
        return;
      }
      // signedOut: wipe the current user's bucket and reset to anonymous. This
      // bridge owns the per-user bucket's deletion on every platform; on the
      // desktop the bucket is the account's file in the main process, and the
      // delete there also drops an import of it not yet written.
      clearAndResetPersistedStore({
        store: useComposerRunSettingsStore,
        anonymousName: composerRunSettingsKey(null),
      });
    },
    [legacyEmail],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  return <>{props.children}</>;
}
