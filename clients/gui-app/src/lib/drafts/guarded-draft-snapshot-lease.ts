import { v4 as uuidv4 } from "uuid";
import {
  holdComposerContentImageRoots,
  releaseComposerContentImageRoots,
} from "@/lib/composer/composer-content-image-roots";
import {
  accountWriteLifetimeCurrent,
  subscribeAccountPreferences,
  subscribeAccountPreferencesReset,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  draftRuntimeRegistry,
  type DraftRuntime,
} from "@/stores/home/draft-runtime-registry";

export interface GuardedDraftSnapshotLease {
  /** Call in the originating operation's finally, even after a throw. */
  readonly releaseOperation: () => void;
  readonly release: () => void;
}

/** Temporarily roots an already-displaced edit while its original owners live. */
export function holdGuardedDraftSnapshot(input: {
  readonly runtime: DraftRuntime;
  readonly lifetime: AccountWriteLifetime;
  readonly scopeCurrent: () => boolean;
  /** Callback-free check of the originating operation's exact token. */
  readonly operationCurrent: () => boolean;
}): GuardedDraftSnapshotLease | null {
  const { runtime, lifetime } = input;
  const scopeCurrent = (): boolean => {
    try {
      return (
        lifetime.accountId !== null &&
        accountWriteLifetimeCurrent(lifetime) &&
        input.scopeCurrent()
      );
    } catch {
      return false;
    }
  };
  let operationOwned = false;
  try {
    operationOwned = input.operationCurrent();
  } catch {
    return null;
  }
  if (
    !runtime.isWriterDisarmed() ||
    !scopeCurrent() ||
    (!runtime.attached() && !operationOwned)
  )
    return null;

  const holderId = `guarded-draft:${uuidv4()}`;
  let released = false;
  let surfaceOwned = false;
  let signal: AbortSignal | null = null;
  let unsubscribeAccount = (): void => {};
  let unsubscribeReset = (): void => {};
  const safely = (run: () => void): void => {
    try {
      run();
    } catch {
      /* Release every owner even when one cleanup fails. */
    }
  };
  const release = (): void => {
    if (released) return;
    released = true;
    safely(() => runtime.clearDisplacedSurfaceRelease(releaseSurface));
    safely(() => signal?.removeEventListener("abort", release));
    safely(unsubscribeAccount);
    safely(unsubscribeReset);
    safely(() => releaseComposerContentImageRoots(holderId));
  };
  const releaseIfUnowned = (): void => {
    if (!surfaceOwned && !operationOwned) release();
  };
  const releaseSurface = (): void => {
    surfaceOwned = false;
    releaseIfUnowned();
  };
  const releaseOperation = (): void => {
    operationOwned = false;
    releaseIfUnowned();
  };
  // Owner callbacks can release the lease synchronously while it is taken.
  const isReleased = (): boolean => released;
  const leaseLost = (held: AbortSignal): boolean =>
    !accountWriteLifetimeCurrent(lifetime) ||
    released ||
    held.aborted ||
    draftRuntimeRegistry.displacedLeaseSignal(runtime, operationOwned) !==
      held ||
    (!surfaceOwned && !operationOwned);
  try {
    holdComposerContentImageRoots(holderId, runtime.store.getState().content);
    signal = draftRuntimeRegistry.displacedLeaseSignal(runtime, operationOwned);
    if (signal === null) {
      release();
      return null;
    }
    signal.addEventListener("abort", release, { once: true });
    unsubscribeAccount = subscribeAccountPreferences(() => {
      if (!scopeCurrent()) release();
    });
    unsubscribeReset = subscribeAccountPreferencesReset(release);
    if (isReleased()) return null;
    surfaceOwned = runtime.bindDisplacedSurfaceRelease(releaseSurface);
    const scopeIsCurrent = scopeCurrent();
    if (operationOwned) operationOwned = input.operationCurrent();
    if (!scopeIsCurrent || leaseLost(signal)) {
      release();
      return null;
    }
    return { releaseOperation, release };
  } catch (error) {
    release();
    throw error;
  }
}
