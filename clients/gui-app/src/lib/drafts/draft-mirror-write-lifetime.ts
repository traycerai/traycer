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

import { availablePhoneDraftLifetime } from "@/lib/persist/phone-draft-journal";

let writes = new AbortController();
let phoneLifetime: string | null | undefined;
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
  const captured = desktopLandingSends()
    ? undefined
    : availablePhoneDraftLifetime();
  if (revision !== seen || phoneLifetime !== captured) {
    phoneLifetime = captured;
    if (revision !== null) {
      writes.abort();
      writes = new AbortController();
      draftSignals.clear();
    }
    revision = seen;
    guardHostDispatch(writes.signal, () => {
      // Check storage at dispatch as another tab's event may still be queued.
      if (
        captured === null ||
        (captured !== undefined && availablePhoneDraftLifetime() !== captured)
      )
        return false;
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

/** A draft write that also ends once `current` is false, checked at dispatch. */
export function draftMirrorSignalWhile(current: () => boolean): AbortSignal {
  const parent = draftMirrorWriteSignal();
  const signal = guardHostDispatch(
    AbortSignal.any([parent]),
    () => draftMirrorWriteIsCurrent(parent) && current(),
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
  return draftMirrorWriteIsOpen(signal) && hostDispatchIsCurrent(signal);
}

/**
 * {@link draftMirrorWriteIsCurrent} by what this window has heard, without
 * asking the main process, whose Clear can still be on its way here. For the
 * steps before one that asks.
 */
export function draftMirrorWriteIsOpen(signal: AbortSignal): boolean {
  return (
    (signal === writes.signal || parentSignals.get(signal) === writes.signal) &&
    !signal.aborted
  );
}
