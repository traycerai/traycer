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
const stopHolds = new Map<
  string,
  { readonly deadline: number; readonly timer: number }
>();
const stopHoldListeners = new Set<() => void>();

function notifyStopHold(): void {
  for (const listener of stopHoldListeners) listener();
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
  const running = stopHolds.get(chatId);
  // A deferred reservation can arrive after a newer Send to the same chat.
  if (remaining <= 0 || (running && running.deadline >= deadline)) return;
  if (running) window.clearTimeout(running.timer);
  const timer = window.setTimeout(() => {
    stopHolds.delete(chatId);
    notifyStopHold();
  }, remaining);
  stopHolds.set(chatId, { deadline, timer });
  if (!running) notifyStopHold();
}
export const stopHeld = (chatId: string): boolean => stopHolds.has(chatId);
export function carryStopHold(from: string, to: string): void {
  holdReservedChat(to, stopHolds.get(from)?.deadline ?? null);
}

export function holdChatStop(chatId: string): void {
  holdReservedChat(chatId, Date.now() + STOP_HOLD_AFTER_SEND_MS);
}
