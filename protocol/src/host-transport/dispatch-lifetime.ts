const dispatchChecks = new WeakMap<object, () => boolean>();
const handoffListeners = new WeakMap<object, () => void>();

/** Keep a dispatch check local to the caller rather than serializing it. */
export function guardHostDispatch<T extends object>(
  item: T,
  current: () => boolean,
): T {
  dispatchChecks.set(item, current);
  return item;
}

export function hostDispatchIsCurrent(item: object | null): boolean {
  return item === null || (dispatchChecks.get(item)?.() ?? true);
}

/**
 * Runs `handedOff` each time a transport takes the request dispatched under
 * `item` to send it: past its last {@link hostDispatchIsCurrent} read, so
 * from then on the host may run it. A request stopped wherever it waited is
 * never taken. One transport attempt is taken once: a session that sends the
 * same frame again after a reconnect takes nothing new.
 */
export function onHostHandoff<T extends object>(
  item: T,
  handedOff: () => void,
): T {
  handoffListeners.set(item, handedOff);
  return item;
}

const awaitingHandoff = new WeakSet<object>();

/** Opt in only on transports that report when the write becomes irreversible. */
export function awaitHostHandoff(signal: AbortSignal): void {
  awaitingHandoff.add(signal);
}

export function hostHandoffPending(signal: AbortSignal): boolean {
  return awaitingHandoff.has(signal);
}

/** A transport has taken the request dispatched under `item`. */
export function noteHostHandoff(item: object | null): void {
  if (item === null) return;
  awaitingHandoff.delete(item);
  handoffListeners.get(item)?.();
}

/** `item` stands in for `from`: `from`'s dispatch check and handoffs apply. */
export function carryHostDispatch<T extends object>(item: T, from: object): T {
  guardHostDispatch(item, () => hostDispatchIsCurrent(from));
  return onHostHandoff(item, () => {
    noteHostHandoff(from);
  });
}

const withdrawals = new WeakMap<object, AbortSignal>();

/** Explicit opt-in. A dispatch check alone is only a preflight check. */
export function withHostWithdrawal<T extends object>(
  item: T,
  signal: AbortSignal | undefined,
): T {
  if (signal !== undefined) withdrawals.set(item, signal);
  return item;
}

export function hostWithdrawal(item: object): AbortSignal | undefined {
  return withdrawals.get(item);
}
