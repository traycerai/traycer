import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

interface SendOwnership {
  readonly ready: Promise<boolean>;
  readonly release: () => void;
  readonly isCurrent: () => boolean;
  granted: boolean;
  exclusive: boolean;
  mounted: number;
  confirmation: {
    readonly token: symbol;
    readonly waiters: Set<() => void>;
  } | null;
}

const ownerships = new Map<string, SendOwnership>();
const handedThisSession = new Set<string>();

/** An originating window may cancel before its task has been confirmed. */
export function markPendingSandboxSendHanded(id: string): void {
  handedThisSession.add(id);
}
export function forgetPendingSandboxSendHanded(id: string): void {
  handedThisSession.delete(id);
}
export function pendingSandboxSendHandedHere(id: string): boolean {
  return handedThisSession.has(id);
}

// A landing that consumed its source and has not finished its create. Its
// give-back is that landing's to make; anything else waits for it to end.
const landingsInFlight = new Set<string>();
const landingListeners = new Set<() => void>();

// Whether this window's landing issued its create. A consumed landing has
// not until it says so; a create proven never sent says so again.
const landingIssues = new Map<string, "issued" | "never">();

export function recordPendingSandboxLandingIssue(
  id: string,
  issue: "issued" | "never",
): void {
  landingIssues.set(id, issue);
}

/** `null` when no landing in this window consumed this send's source. */
export function pendingSandboxLandingIssue(
  id: string,
): "issued" | "never" | null {
  return landingIssues.get(id) ?? null;
}

/** Hold a consumed landing until the returned release runs, once. */
export function holdPendingSandboxLanding(id: string): () => void {
  landingsInFlight.add(id);
  if (!landingIssues.has(id)) landingIssues.set(id, "never");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    landingsInFlight.delete(id);
    for (const listener of landingListeners) listener();
  };
}
export function pendingSandboxLandingInFlight(id: string): boolean {
  return landingsInFlight.has(id);
}
export function subscribePendingSandboxLandings(
  listener: () => void,
): () => void {
  landingListeners.add(listener);
  return () => landingListeners.delete(listener);
}

/**
 * Reserve before publishing a new send, so another window cannot reclaim its
 * still-unconfirmed task while the originating window creates that task.
 * Delivery IDs remain stable in shells without Web Locks.
 */
export function reservePendingSandboxSendOwnership(id: string): SendOwnership {
  const existing = ownerships.get(id);
  if (existing !== undefined) return existing;
  const abort = new AbortController();
  let resolveReady = (_ready: boolean): void => undefined;
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });
  let releaseHold = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  let unsubscribe = (): void => undefined;
  const ownership: SendOwnership = {
    ready,
    isCurrent: () => ownerships.get(id) === ownership,
    granted: false,
    exclusive: false,
    mounted: 0,
    confirmation: null,
    release: () => {
      if (ownerships.get(id) !== ownership) return;
      ownerships.delete(id);
      unsubscribe();
      wakeConfirmation(ownership);
      abort.abort();
      grant(false);
      releaseHold();
    },
  };
  const grant = (granted: boolean): void => {
    ownership.granted = granted;
    resolveReady(granted);
  };
  ownerships.set(id, ownership);
  unsubscribe = usePendingSandboxSendStore.subscribe((state) => {
    if (!Object.hasOwn(state.sends, id) || state.sends[id].delivery !== null) {
      ownership.release();
    }
  });
  const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
  const locks = navigatorWithLocks.locks;
  if (locks === undefined) {
    grant(true);
    return ownership;
  }
  void locks
    .request(
      `traycer:pending-sandbox-send:${id}`,
      { signal: abort.signal },
      async () => {
        // A queued window's hydrated snapshot may have been delivered or
        // cancelled already. Preserve its unsubmitted composer stages.
        await Promise.all([
          useStagedSandboxStore.persist.rehydrate(),
          usePendingSandboxSendStore.persist.rehydrate(),
        ]);
        if (abort.signal.aborted) return;
        ownership.exclusive = true;
        grant(true);
        await held;
      },
    )
    .catch(() => {
      // An unavailable lock service uses the same idempotent identities as a
      // shell without Web Locks. Cancellation never grants ownership.
      grant(!abort.signal.aborted);
    });
  return ownership;
}

/** Release only the originating reservation's transient confirmation hold. */
function wakeConfirmation(ownership: SendOwnership): void {
  const hold = ownership.confirmation;
  if (hold === null) return;
  ownership.confirmation = null;
  ownership.mounted -= 1;
  const waiters = [...hold.waiters];
  hold.waiters.clear();
  for (const wake of waiters) queueMicrotask(wake);
  queueMicrotask(() => {
    if (ownership.mounted === 0) ownership.release();
  });
}

/** Keep the driver from taking over during this exact origin's confirmation. */
export function holdPendingSendConfirmation(
  id: string,
  originalCurrent: () => boolean,
): (() => void) | null {
  const ownership = ownerships.get(id);
  if (
    ownership === undefined ||
    !ownership.isCurrent() ||
    !originalCurrent() ||
    !ownership.exclusive ||
    !ownership.granted ||
    ownership.confirmation !== null
  )
    return null;
  const token = Symbol();
  ownership.mounted += 1;
  ownership.confirmation = { token, waiters: new Set() };
  return () => {
    if (ownership.confirmation?.token === token) wakeConfirmation(ownership);
  };
}

/** Subscribe only while a confirmation is held; a wake must recheck authority. */
export function waitForPendingSendConfirmation(
  id: string,
  wake: () => void,
): (() => void) | null {
  const ownership = ownerships.get(id);
  const hold = ownership?.confirmation;
  if (
    ownership === undefined ||
    hold === null ||
    hold === undefined ||
    !ownership.isCurrent()
  )
    return null;
  hold.waiters.add(wake);
  return () => {
    hold.waiters.delete(wake);
  };
}

/** An image upload that outlived its driver no longer owns its delivery. */
export function ownsPendingSandboxSend(id: string): boolean {
  return ownerships.get(id)?.granted === true;
}

/** Only an exclusive lock proves the window creating an unconfirmed task left. */
export function ownsPendingSandboxSendExclusively(id: string): boolean {
  const ownership = ownerships.get(id);
  return ownership?.granted === true && ownership.exclusive;
}

/** Unmarked deliveries also work in shells without Web Locks. A new grant
 * in the same window must never revive an upload from an older driver. */
export function capturePendingDelivery(id: string): () => boolean {
  const owner = ownerships.get(id);
  return () => owner?.granted === true && ownerships.get(id) === owner;
}

/** Capture this exact granted reservation; a replacement never inherits it. */
export function capturePendingSandboxSendReservation(
  id: string,
): (() => boolean) | null {
  const ownership = ownerships.get(id);
  if (ownership === undefined) return null;
  const current = (): boolean =>
    ownerships.get(id) === ownership &&
    ownership.granted &&
    ownership.exclusive;
  return current() ? current : null;
}

/** Wait only for the reservation already held by this originating send. */
export async function waitPendingSandboxSendReservation(
  id: string,
): Promise<(() => boolean) | null> {
  const ownership = ownerships.get(id);
  if (ownership === undefined || !(await ownership.ready)) return null;
  const current = (): boolean =>
    ownerships.get(id) === ownership &&
    ownership.granted &&
    ownership.exclusive;
  return current() ? current : null;
}

/** Hold ownership for a mounted driver; a remount keeps its reservation. */
export function holdPendingSandboxSendOwnership(id: string): {
  readonly ready: Promise<boolean>;
  readonly release: () => void;
} {
  const ownership = reservePendingSandboxSendOwnership(id);
  ownership.mounted += 1;
  return {
    ready: ownership.ready,
    release: () => {
      ownership.mounted -= 1;
      queueMicrotask(() => {
        if (ownership.mounted === 0) ownership.release();
      });
    },
  };
}
