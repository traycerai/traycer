/**
 * How long Stop stays disabled after a tap on Send on a phone. The send
 * empties the draft, so the button under the finger becomes Stop at once; the
 * second tap of a double tap must not end the turn the first tap fed.
 *
 * Module state, not component state: ending a queued-message edit remounts
 * the composer, and the hold must outlive that. Keyed by the composer's chat
 * (`useComposerTileId`), so a send in one chat never holds another chat's
 * Stop, and opening another chat does not inherit the hold.
 */
const STOP_HOLD_AFTER_SEND_MS = 500;
/** Chat id → the timer that ends its hold. */
const stopHoldTimers = new Map<string, number>();
const stopHoldListeners = new Set<() => void>();

function notifyStopHold(): void {
  for (const listener of stopHoldListeners) listener();
}

/** Starts this chat's hold, or restarts it from now on a second send. */
function holdStopAfterSend(chatId: string, remaining: number): void {
  const running = stopHoldTimers.get(chatId);
  if (running !== undefined) window.clearTimeout(running);
  stopHoldTimers.set(
    chatId,
    window.setTimeout(() => {
      stopHoldTimers.delete(chatId);
      notifyStopHold();
    }, remaining),
  );
  if (running === undefined) notifyStopHold();
}

export function subscribeStopHold(listener: () => void): () => void {
  stopHoldListeners.add(listener);
  return () => {
    stopHoldListeners.delete(listener);
  };
}

let landingDeadline: number | null = null;
export function phoneLandingPress(submit: () => void): void {
  landingDeadline = Date.now() + STOP_HOLD_AFTER_SEND_MS;
  try {
    submit();
  } finally {
    landingDeadline = null;
  }
}
// Account selection may defer the same manual press beyond the callback.
export function currentLandingDeadline(): number | null {
  return landingDeadline;
}
export function holdReservedChat(
  chatId: string,
  deadline: number | null,
): void {
  if (deadline === null) return;
  const remaining = deadline - Date.now();
  if (remaining > 0 && !stopHoldTimers.has(chatId))
    holdStopAfterSend(chatId, remaining);
}
export const stopHeld = (chatId: string): boolean => stopHoldTimers.has(chatId);
export function holdChatStop(chatId: string): void {
  holdStopAfterSend(chatId, STOP_HOLD_AFTER_SEND_MS);
}
