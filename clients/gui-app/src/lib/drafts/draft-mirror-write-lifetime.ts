import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  currentDesktopClearRevision,
  preferenceStorage,
  subscribeDraftsClear,
} from "@/lib/persist/preference-storage";
import {
  desktopLandingDraftAdmission,
  desktopLandingSends,
} from "@/lib/persist/landing-sends-port";

let writes = new AbortController();
let revision: number | null = null;
const draftSignals = new Map<string, AbortSignal>();
const parentSignals = new WeakMap<AbortSignal, AbortSignal>();

export function endDraftMirrorWrites(): void {
  const before = writes;
  writes = new AbortController();
  revision = null;
  draftSignals.clear();
  before.abort();
}

subscribeDraftsClear(endDraftMirrorWrites);

/** One signal for every write created in this account since the last Clear. */
export function draftMirrorWriteSignal(): AbortSignal {
  const seen = preferenceStorage.editClearRevision();
  if (revision !== seen) {
    if (revision !== null) {
      writes.abort();
      writes = new AbortController();
      draftSignals.clear();
    }
    revision = seen;
    guardHostDispatch(writes.signal, () => {
      const accepted = currentDesktopClearRevision();
      return accepted === null || accepted === seen;
    });
  }
  return writes.signal;
}

/** A draft write that also ends with its submitting attempt. */
export function draftMirrorAttemptSignal(attempt: AbortSignal): AbortSignal {
  const parent = draftMirrorWriteSignal();
  const signal = guardHostDispatch(AbortSignal.any([parent, attempt]), () =>
    draftMirrorWriteIsCurrent(parent),
  );
  parentSignals.set(signal, parent);
  return signal;
}

export function mirroredDraftWriteSignal(
  signal: AbortSignal,
  draftId: string,
  kind: string,
): AbortSignal {
  if (
    !desktopLandingSends() ||
    signal !== writes.signal ||
    (kind !== "chat-composer" && kind !== "new-chat")
  )
    return signal;
  const existing = draftSignals.get(draftId);
  if (existing !== undefined) return existing;
  const guarded = guardHostDispatch(
    AbortSignal.any([signal]),
    () =>
      draftMirrorWriteIsCurrent(signal) &&
      desktopLandingDraftAdmission(draftId) === "allowed",
  );
  parentSignals.set(guarded, signal);
  draftSignals.set(draftId, guarded);
  return guarded;
}

export function draftMirrorRequestLifetime(signal: AbortSignal): {
  readonly signal: AbortSignal;
  readonly dispatchSignal: AbortSignal;
} {
  return { signal, dispatchSignal: signal };
}

export function draftMirrorWriteIsCurrent(signal: AbortSignal): boolean {
  return (
    (signal === writes.signal || parentSignals.get(signal) === writes.signal) &&
    !signal.aborted &&
    hostDispatchIsCurrent(signal)
  );
}
