/**
 * Tells a caller, once, when its keyed request leaves for the host or first
 * has to wait: whichever comes first of the frame's write, a wait for the
 * connection or its token, and a first failed try. The caller names the
 * request by its idempotency key before sending it.
 */
const waiting = new Map<string, () => void>();

/** Calls `told` once for the request keyed `key`; the answer unregisters it. */
export function onRequestLeaving(key: string, told: () => void): () => void {
  waiting.set(key, told);
  return () => {
    if (waiting.get(key) === told) waiting.delete(key);
  };
}

export function requestLeaving(key: string | null): void {
  if (key === null) return;
  const told = waiting.get(key);
  if (told === undefined) return;
  waiting.delete(key);
  told();
}
