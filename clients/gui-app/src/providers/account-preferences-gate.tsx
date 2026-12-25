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
import {
  accountPreferenceEdgeRuns,
  subscribeAccountPreferenceEdge,
  takeAccountPreferenceEdge,
} from "@/providers/account-preference-edge";

/** The longest a launch waits for the account's records before it shows the app. */
export const ACCOUNT_LAUNCH_WAIT_MS = 2_000;

export interface AccountPreferencesGateProps {
  readonly children: ReactNode;
}

/**
 * Keeps the per-account stores on the records of the account this window is
 * signed in as, through `startAccountPreferenceEdge`, which decides every
 * binding.
 *
 * At launch it shows nothing until those records install, for at most
 * `ACCOUNT_LAUNCH_WAIT_MS`; after that the app shows with the stores running
 * in memory until they do. After launch the app stays mounted through every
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
      takeAccountPreferenceEdge({
        onLaterEdge: () => {
          setLaunchAccount(null);
        },
      }),
    [],
  );

  // The records can be installed before the edge has put the stores on them.
  const storesFollow = useSyncExternalStore(
    subscribeAccountPreferenceEdge,
    accountPreferenceEdgeRuns,
  );
  const installed = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
  );
  if (launchAccount !== null && storesFollow && installed === launchAccount) {
    setLaunchAccount(null);
  }
  // Local Storage serves every bucket at once: only the desktop waits.
  if (launchAccount !== null && accountPreferencesServedByMainProcess()) {
    return null;
  }
  return <>{props.children}</>;
}
