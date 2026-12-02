import { subscribeDraftsClear } from "@/lib/persist/preference-storage";

let writes = new AbortController();

subscribeDraftsClear(() => {
  const before = writes;
  writes = new AbortController();
  before.abort();
});

/** One signal for every write created under the same applied desktop Clear. */
export function draftMirrorWriteSignal(): AbortSignal {
  return writes.signal;
}

export function draftMirrorRequestLifetime(signal: AbortSignal): {
  readonly signal: AbortSignal;
  readonly dispatchSignal: AbortSignal;
} {
  return { signal, dispatchSignal: signal };
}

export function draftMirrorWriteIsCurrent(signal: AbortSignal): boolean {
  return signal === writes.signal;
}
