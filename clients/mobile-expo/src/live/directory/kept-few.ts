const KEPT = 6;

interface Idle {
  /** Whether nothing shows it. */
  idle(): boolean;
}

/**
 * The value for `key`, made once and kept among the few asked for last. One
 * that still shows is never dropped.
 */
export function keptFew<T extends Idle>(
  held: Map<string, T>,
  key: string,
  make: () => T,
  drop: (value: T) => void,
): T {
  const value = held.get(key) ?? make();
  held.delete(key);
  for (const [oldest, other] of held) {
    if (held.size < KEPT) break;
    if (!other.idle()) continue;
    held.delete(oldest);
    drop(other);
  }
  held.set(key, value);
  return value;
}
