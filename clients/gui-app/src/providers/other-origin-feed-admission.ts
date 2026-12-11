/**
 * How many other-origin copy-delta feeds may dial at once.
 *
 * A session that is already ready does not take a slot: it is subscribed
 * immediately. Only a feed that still has to dial holds one.
 */
export const OTHER_ORIGIN_FEED_DIAL_LIMIT = 4;

const holders = new Set<string>();
const listeners = new Set<() => void>();

function notifyAdmission(): void {
  for (const listener of [...listeners]) listener();
}

/** Whether this computer currently holds a feed dial slot. */
export function holdsOtherOriginDial(hostId: string): boolean {
  return holders.has(hostId);
}

export function tryAcquireOtherOriginDial(hostId: string): boolean {
  if (holders.has(hostId)) return true;
  if (holders.size >= OTHER_ORIGIN_FEED_DIAL_LIMIT) return false;
  holders.add(hostId);
  notifyAdmission();
  return true;
}

export function releaseOtherOriginDial(hostId: string): void {
  if (!holders.delete(hostId)) return;
  notifyAdmission();
}

export function subscribeOtherOriginDialAdmission(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function otherOriginDialsInFlight(): number {
  return holders.size;
}

export function resetOtherOriginFeedAdmissionForTests(): void {
  holders.clear();
  notifyAdmission();
}
