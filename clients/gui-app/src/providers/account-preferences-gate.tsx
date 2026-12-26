import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  accountPreferencesServedByMainProcess,
  installedAccountPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { useSavedTabsKnown } from "@/providers/use-saved-tabs-known";

/** The longest a launch waits for the account's records and tabs before it shows the app. */
export const ACCOUNT_LAUNCH_WAIT_MS = 2_000;

export interface AccountPreferencesGateProps {
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
}

/**
 * Keeps the per-account stores on the records of the account this window is
 * signed in as, through `startAccountPreferenceEdge`, which decides every
 * binding.
 *
 * It keeps the launch surface until the records and saved tabs arrive,
 * for at most `ACCOUNT_LAUNCH_WAIT_MS`. If the wait expires, the app opens
 * with the stores running in memory until the records arrive. An app
 * drawn before its tabs would take the empty strip for the person's own: the Start Page
 * in front, no task open. After launch the app stays mounted through every
 * sign-in, switch and sign-out, as it always has. On the web and the phone
 * nothing is waited for.
 */
export function AccountPreferencesGate(
  props: AccountPreferencesGateProps,
): ReactNode {
  // The account the launch waits for; the first render already waits.
  const [launchAccount, setLaunchAccount] = useState<string | null>(() => {
    const state = useAuthStore.getState();
    const userId = state.profile?.userId ?? null;
    return admitsLocalPlane(state.status) && userId !== null && userId !== ""
      ? userId
      : null;
  });

  useEffect(() => {
    if (launchAccount === null) return;
    const timer = window.setTimeout(() => {
      setLaunchAccount(null);
    }, ACCOUNT_LAUNCH_WAIT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [launchAccount]);

  useEffect(
    () =>
      startAccountPreferenceEdge({
        onLaterEdge: () => {
          setLaunchAccount(null);
        },
      }),
    [],
  );

  const installed = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
  );
  const savedTabsKnown = useSavedTabsKnown();
  const launched = installed === launchAccount && savedTabsKnown;
  if (launchAccount !== null && launched) {
    setLaunchAccount(null);
  }
  // Local Storage serves every bucket at once: only the desktop waits.
  if (
    launchAccount !== null &&
    accountPreferencesServedByMainProcess() &&
    !launched
  ) {
    return props.fallback ?? null;
  }
  return <>{props.children}</>;
}
