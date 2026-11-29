import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  accountPreferencesAdoptInMainProcess,
  bindAccountPreferences,
  installedAccountPreferences,
  removeLegacyAccountBuckets,
  resetAccountPreferenceStores,
  type AccountPreferenceTarget,
  subscribeAccountPreferences,
  subscribeAccountPreferencesCleared,
} from "@/lib/persist/preference-storage";
import type { PersistLifecycleStore } from "@/lib/persist/zustand-persist-lifecycle";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useGithubMentionFilterStore } from "@/stores/composer/github-mention-filter-store";

interface AccountStore {
  readonly rehydrate: () => void;
  readonly reset: () => void;
}

function accountStore<State>(
  store: PersistLifecycleStore<State>,
): AccountStore {
  return {
    rehydrate: () => {
      void store.persist.rehydrate();
    },
    reset: () => {
      store.setState(store.getInitialState());
    },
  };
}

/** The stores that persist through `accountPreferenceStorage`. */
const ACCOUNT_STORES: readonly AccountStore[] = [
  accountStore(useComposerRunSettingsStore),
  accountStore(useComposerHarnessMemoryStore),
  accountStore(useWorktreeIntentMemoryStore),
  accountStore(useSurfaceHostSelectionStore),
  accountStore(useGithubMentionFilterStore),
];

export interface AccountPreferencesGateProps {
  readonly children: ReactNode;
}

/**
 * Keeps the per-account stores on the records of the account this window is
 * signed in as.
 *
 * At launch it shows nothing until those records are installed, which the
 * storage bounds: a window whose records do not arrive in time serves them
 * from Local Storage instead. After that the app stays mounted through every
 * sign-in, switch and sign-out, as it always has; the stores read nothing and
 * write nothing until the new account's records install, then rehydrate.
 *
 * It sits below every lifecycle bridge, so its effects run before theirs: an
 * account switch drops the old account's records before the bridges retarget
 * the stores, and a sign-out lets go of them before the bridges delete the
 * bucket. It follows the same identity transitions the bridges do, so a
 * held sign-in attempt changes nothing here either. On the web and the phone
 * nothing is waited for.
 */
export function AccountPreferencesGate(
  props: AccountPreferencesGateProps,
): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // Only to name the account's old email-named buckets; NOT an identity.
  const legacyEmail = useAuthStore((state) => state.profile?.email ?? null);
  // The account the launch waits for; the first render already waits.
  const [launchAccount, setLaunchAccount] = useState<string | null>(() =>
    admitsLocalPlane(status) ? nonEmpty(userId) : null,
  );
  const bound = useRef<AccountPreferenceTarget | null>(null);

  // Declared before the transition hook: its effect subscribes first, so it
  // hears the install that the bind below can start.
  useEffect(
    () =>
      subscribeAccountPreferences(() => {
        if (!accountPreferencesAdoptInMainProcess()) return;
        if (installedAccountPreferences() === null) return;
        for (const store of ACCOUNT_STORES) store.rehydrate();
      }),
    [],
  );

  // A reset cleared the account's records: back to defaults, not to what the
  // stores held, and without writing the defaults back as records.
  useEffect(
    () =>
      subscribeAccountPreferencesCleared(() => {
        resetAccountPreferenceStores(() => {
          for (const store of ACCOUNT_STORES) store.reset();
        });
      }),
    [],
  );

  // Heard synchronously, inside the auth store's own update: a direct switch
  // puts the stores back to their defaults before any component renders the
  // new identity, so no commit shows the new account with the old one's
  // picks. The transition below then binds and retargets as usual.
  useEffect(
    () =>
      useAuthStore.subscribe((state) => {
        const shown = bound.current?.accountId ?? null;
        const next = admitsLocalPlane(state.status)
          ? nonEmpty(state.profile?.userId ?? null)
          : null;
        if (shown === null || next === null || next === shown) return;
        resetAccountPreferenceStores(() => {
          for (const store of ACCOUNT_STORES) store.reset();
        });
      }),
    [],
  );

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      const accountId =
        transition.kind === "signedOut" ? null : nonEmpty(transition.userId);
      const target = accountId === null ? null : { accountId, legacyEmail };
      const previous = bound.current;
      bound.current = target;
      bindAccountPreferences(target);
      if (transition.kind === "signedOut" && previous !== null) {
        removeLegacyAccountBuckets(previous);
      }
      if (transition.kind !== "signedIn" || !transition.isInitialMount) {
        setLaunchAccount(null);
      }
    },
    [legacyEmail],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  const installed = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
  );
  // Local Storage serves every bucket at once: only the desktop waits.
  if (
    launchAccount !== null &&
    accountPreferencesAdoptInMainProcess() &&
    installed !== launchAccount
  ) {
    return null;
  }
  return <>{props.children}</>;
}

function nonEmpty(value: string | null): string | null {
  return value === null || value.length === 0 ? null : value;
}
