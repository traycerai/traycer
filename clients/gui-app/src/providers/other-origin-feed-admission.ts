/**
 * How many other-origin copy-delta feeds may dial at once.
 *
 * A session that is already ready does not take a slot: it is subscribed
 * immediately. A slot is one dial attempt. When that attempt fails and
 * another computer is waiting, the holder goes to the back of the queue
 * and the computer that has been waiting longest takes the slot. With
 * nobody waiting, a failed attempt keeps its slot and the session's own
 * reconnect proceeds. Nothing here outlives the feed that wanted it:
 * a release drops both the slot and the queue entry.
 */
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";

export const OTHER_ORIGIN_FEED_DIAL_LIMIT = 4;

const holders = new Set<string>();
const waiters: string[] = [];
const listeners = new Set<() => void>();

function notifyAdmission(): void {
  for (const listener of [...listeners]) listener();
}

/** Gives free slots to waiters, oldest first. Returns whether anyone moved. */
function grantWaitingFeeds(): boolean {
  let granted = false;
  while (holders.size < OTHER_ORIGIN_FEED_DIAL_LIMIT && waiters.length > 0) {
    const next = waiters.shift();
    if (next === undefined) break;
    if (holders.has(next)) continue;
    holders.add(next);
    granted = true;
  }
  return granted;
}

/** Whether this computer currently holds a feed dial slot. */
export function holdsOtherOriginDial(hostId: string): boolean {
  return holders.has(hostId);
}

/**
 * Takes a free slot, or joins the tail if the slots are full or someone
 * is already waiting. Already holding is not a new grant. Already waiting
 * keeps its place.
 */
export function tryAcquireOtherOriginDial(hostId: string): boolean {
  if (holders.has(hostId)) return true;
  const alreadyWaiting = waiters.includes(hostId);
  if (!alreadyWaiting) {
    if (waiters.length === 0 && holders.size < OTHER_ORIGIN_FEED_DIAL_LIMIT) {
      holders.add(hostId);
      notifyAdmission();
      return true;
    }
    waiters.push(hostId);
  }
  if (grantWaitingFeeds()) notifyAdmission();
  return holders.has(hostId);
}

/**
 * The dial attempt for a holder failed. With nobody waiting the holder
 * keeps the slot. Otherwise it joins the tail and the oldest waiter is
 * granted, so a failed computer cannot retake a slot ahead of one that
 * was already waiting.
 */
export function noteOtherOriginDialFailed(hostId: string): void {
  if (!holders.has(hostId) || waiters.length === 0) return;
  holders.delete(hostId);
  const queuedAt = waiters.indexOf(hostId);
  if (queuedAt >= 0) waiters.splice(queuedAt, 1);
  waiters.push(hostId);
  grantWaitingFeeds();
  notifyAdmission();
}

export function releaseOtherOriginDial(hostId: string): void {
  const held = holders.delete(hostId);
  const queuedAt = waiters.indexOf(hostId);
  const waiting = queuedAt >= 0;
  if (waiting) waiters.splice(queuedAt, 1);
  if (!held && !waiting) return;
  if (held) grantWaitingFeeds();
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

export function otherOriginDialWaiterCount(): number {
  return waiters.length;
}

export function resetOtherOriginFeedAdmissionForTests(): void {
  holders.clear();
  waiters.length = 0;
  notifyAdmission();
}

// A failed remote-relay dial is the session's own report, the same one
// that accompanies the dial-failure line. The store, not each feed, decides
// whether that attempt still holds its slot.
transportEvidenceRelay.subscribeRemoteDialAttempt((hostId, outcome) => {
  if (outcome === "failed") noteOtherOriginDialFailed(hostId);
});
