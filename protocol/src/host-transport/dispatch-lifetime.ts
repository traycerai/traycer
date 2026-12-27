const dispatchChecks = new WeakMap<object, () => boolean>();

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
