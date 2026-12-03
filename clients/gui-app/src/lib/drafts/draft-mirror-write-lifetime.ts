import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  currentDesktopClearRevision,
  preferenceStorage,
  subscribeDraftsClear,
} from "@/lib/persist/preference-storage";

let writes = new AbortController();
let revision: number | null = null;

subscribeDraftsClear(() => {
  const before = writes;
  writes = new AbortController();
  revision = null;
  before.abort();
});

/** One signal for every write created under the same applied desktop Clear. */
export function draftMirrorWriteSignal(): AbortSignal {
  const seen = preferenceStorage.editClearRevision();
  if (revision !== seen) {
    if (revision !== null) {
      writes.abort();
      writes = new AbortController();
    }
    revision = seen;
    guardHostDispatch(writes.signal, () => {
      const accepted = currentDesktopClearRevision();
      return accepted === null || accepted === seen;
    });
  }
  return writes.signal;
}

export function draftMirrorRequestLifetime(signal: AbortSignal): {
  readonly signal: AbortSignal;
  readonly dispatchSignal: AbortSignal;
} {
  return { signal, dispatchSignal: signal };
}

export function draftMirrorWriteIsCurrent(signal: AbortSignal): boolean {
  return signal === writes.signal && hostDispatchIsCurrent(signal);
}
