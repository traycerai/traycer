import type { RecordLedger } from "@/stores/chats/transcript-window";

/**
 * A map that counts every entry it is read for: each `get` or `has`, and each
 * entry an iteration yields. Building it counts nothing.
 */
class CountingMap<K, V> extends Map<K, V> {
  constructor(
    entries: ReadonlyMap<K, V>,
    private readonly onVisit: () => void,
  ) {
    super(entries);
  }

  override get(key: K): V | undefined {
    this.onVisit();
    return super.get(key);
  }

  override has(key: K): boolean {
    this.onVisit();
    return super.has(key);
  }

  override *values(): MapIterator<V> {
    for (const value of super.values()) {
      this.onVisit();
      yield value;
    }
  }

  override *entries(): MapIterator<[K, V]> {
    for (const entry of super.entries()) {
      this.onVisit();
      yield entry;
    }
  }

  override *keys(): MapIterator<K> {
    for (const key of super.keys()) {
      this.onVisit();
      yield key;
    }
  }

  override [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }

  override forEach(
    callback: Parameters<Map<K, V>["forEach"]>[0],
    thisArg: Parameters<Map<K, V>["forEach"]>[1],
  ): void {
    for (const [key, value] of this.entries())
      callback.call(thisArg, value, key, this);
  }
}

/**
 * `window` read through maps that count every record read from them. Imports
 * no runtime module, so a `vi.mock` factory of the record cache can load it.
 */
export function countingLedger(
  window: RecordLedger,
  onVisit: () => void,
): RecordLedger {
  return {
    messages: new CountingMap(window.messages, onVisit),
    events: new CountingMap(window.events, onVisit),
    revision: window.revision,
  };
}
