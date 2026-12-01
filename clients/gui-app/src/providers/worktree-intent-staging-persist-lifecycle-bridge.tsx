import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import {
  discardStagingOnAuthEnd,
  resetMountedStaging,
  retargetWorktreeStaging,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import { worktreeIntentStagingKey } from "@/lib/persist";
import {
  onDesktopAccountClear,
  onDesktopReceiptFence,
} from "@/lib/persist/preference-storage";
import { publishWorktreeStagingScope } from "@/lib/worktree/worktree-staging-lifetime";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { subscribeNamedAccountRetirement } from "@/lib/persist/named-account-retirement";
import { DesktopStagingReadyContext } from "@/providers/desktop-account-retirement";
import { deleteNamedPersistedBucket } from "@/lib/persist/zustand-persist-lifecycle";

export interface WorktreeIntentStagingPersistLifecycleBridgeProps {
  readonly children: ReactNode;
}

function dropRetiredStaging(key: string): void {
  try {
    deleteNamedPersistedBucket(key);
  } catch (error) {
    // The retirement fan-out still has to reach the other subscribers.
    console.error("could not delete the retired staging bucket", error);
  }
}

function finishMountedRetirement(accountId: string): void {
  const store = useWorktreeIntentStagingStore;
  const anonymousName = worktreeIntentStagingKey(null);
  const mountedName = store.persist.getOptions().name;
  if (mountedName === anonymousName) return;

  // The landing workspace can stage again between the named notice and
  // the committed sign-out. Retarget before removing that account's key.
  store.persist.setOptions({ name: anonymousName });
  try {
    store.setState(store.getInitialState());
  } catch (error) {
    console.error("could not reset the signed-out staging bucket", error);
  } finally {
    const retiredName = worktreeIntentStagingKey(accountId);
    if (mountedName === retiredName)
      discardStagingOnAuthEnd(retiredName, () =>
        dropRetiredStaging(retiredName),
      );
    publishWorktreeStagingScope(accountId);
  }
}

export function WorktreeIntentStagingPersistLifecycleBridge(
  props: WorktreeIntentStagingPersistLifecycleBridgeProps,
): ReactNode {
  const status = useAuthStore((state) => state.status);
  const stagingReady = useContext(DesktopStagingReadyContext);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // Only to name the pre-userId key for one-time adoption; NOT an identity.
  const legacyEmail = useAuthStore((state) => state.profile?.email ?? null);

  const pendingRetargetReset = useRef<string | null>(null);

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      const pendingReset = pendingRetargetReset.current;
      pendingRetargetReset.current = null;
      if (
        transition.kind === "signedIn" ||
        transition.kind === "userSwitched"
      ) {
        const name = worktreeIntentStagingKey(transition.userId);
        const retiredDuringRetarget = pendingReset === name;
        retargetWorktreeStaging(
          name,
          // A pending retirement already discarded this account's staging.
          retiredDuringRetarget || legacyEmail === null
            ? null
            : worktreeIntentStagingKey(legacyEmail),
        );
        publishWorktreeStagingScope(null);
        return;
      }
      const accountId = useAuthStore.getState().namedRetirementAccountId;
      if (accountId !== null) finishMountedRetirement(accountId);
    },
    [legacyEmail],
  );

  useAuthIdentityTransition(
    stagingReady ? status : "signing-in",
    userId,
    onTransition,
  );

  useEffect(() => {
    const stopFence = onDesktopReceiptFence((accountId) => {
      if (
        useWorktreeIntentStagingStore.persist.getOptions().name !==
        worktreeIntentStagingKey(accountId)
      )
        return;
      publishWorktreeStagingScope(accountId);
      resetMountedStaging();
    });
    const stopClear = onDesktopAccountClear(() => {
      const account = useAuthStore.getState().profile?.userId ?? null;
      publishWorktreeStagingScope(account);
      resetMountedStaging();
    });
    const stopAuth = useAuthStore.subscribe((state, previous) => {
      const accountId = state.namedRetirementAccountId;
      if (
        accountId !== null &&
        accountId !== previous.namedRetirementAccountId
      ) {
        finishMountedRetirement(accountId);
      }
    });
    const stopRetirement = subscribeNamedAccountRetirement((accountId) => {
      const key = worktreeIntentStagingKey(accountId);
      const store = useWorktreeIntentStagingStore;
      // The mounted bucket stays bound while a relayed attempt is showing.
      if (store.persist.getOptions().name === key) {
        store.setState(store.getInitialState());
        return;
      }
      const state = useAuthStore.getState();
      if (
        state.profile?.userId === accountId &&
        admitsLocalPlane(state.status)
      ) {
        pendingRetargetReset.current = key;
      }
    });
    return () => {
      stopFence();
      stopAuth();
      stopRetirement();
      stopClear();
    };
  }, []);

  return <>{props.children}</>;
}
