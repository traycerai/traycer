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
const draftSignals = new Map<
  string,
  {
    readonly controller: AbortController;
    readonly upload: AbortSignal;
    readonly blobs: AbortSignal;
  }
>();
const parentSignals = new WeakMap<AbortSignal, AbortSignal>();

subscribeDraftsClear(() => {
  const before = writes;
  writes = new AbortController();
  revision = null;
  draftSignals.clear();
  before.abort();
});

/** One signal for every write created under the same applied desktop Clear. */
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

// A carry invalidates only this window's collected uploads. A sibling can
// keep the same id and publish newer content after a declined detach.
export function discardComposerUploads(draftId: string): void {
  const previous = draftSignals.get(draftId);
  draftSignals.delete(draftId);
  previous?.controller.abort();
}

function signalsForDraft(draftId: string) {
  const parent = draftMirrorWriteSignal();
  const existing = draftSignals.get(draftId);
  if (existing !== undefined) return existing;
  const controller = new AbortController();
  const upload = draftMirrorAttemptSignal(controller.signal);
  const blobs = guardHostDispatch(
    AbortSignal.any([upload]),
    () =>
      draftMirrorWriteIsCurrent(upload) &&
      desktopLandingDraftAdmission(draftId) === "allowed",
  );
  parentSignals.set(blobs, parent);
  const signals = { controller, upload, blobs };
  draftSignals.set(draftId, signals);
  return signals;
}

export function composerUploadSignal(draftId: string): AbortSignal {
  return desktopLandingSends()
    ? signalsForDraft(draftId).upload
    : draftMirrorWriteSignal();
}

export function mirroredDraftWriteSignal(
  signal: AbortSignal,
  draftId: string,
  kind: string,
): AbortSignal {
  if (
    !desktopLandingSends() ||
    (kind !== "chat-composer" && kind !== "new-chat")
  )
    return signal;
  const signals = signalsForDraft(draftId);
  return signal === writes.signal || signal === signals.upload
    ? signals.blobs
    : signal;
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
