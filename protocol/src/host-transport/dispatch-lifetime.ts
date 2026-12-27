const starts = new WeakMap<object, () => void>();
export function onHostDispatch(item: object, action: () => void): void {
  starts.set(item, action);
}
export function beginHostDispatch(item: object): void {
  const action = starts.get(item);
  if (action) {
    starts.delete(item);
    action();
  }
}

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
