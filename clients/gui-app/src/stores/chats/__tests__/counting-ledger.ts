import type { RecordLedger } from "@/stores/chats/transcript-window";

/** A map that counts every `get`. */
class CountingMap<K, V> extends Map<K, V> {
  constructor(
    entries: ReadonlyMap<K, V>,
    private readonly onGet: () => void,
  ) {
    super(entries);
  }

  override get(key: K): V | undefined {
    this.onGet();
    return super.get(key);
  }
}

/**
 * `window` read through maps that count every lookup. Imports no runtime
 * module, so a `vi.mock` factory of the record cache can load it.
 */
export function countingLedger(
  window: RecordLedger,
  onGet: () => void,
): RecordLedger {
  return {
    messages: new CountingMap(window.messages, onGet),
    events: new CountingMap(window.events, onGet),
    revision: window.revision,
  };
}
