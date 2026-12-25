import { keys, readItem, removeItem, writeItem } from "../../../native/storage";

/**
 * One row per draft, kept on the phone and read from memory after the first
 * time. A row comes back exactly as `set` was given it.
 */
export class KeptByDraft<Row> {
  private readonly rows = new Map<string, Row>();
  private readonly listeners = new Set<() => void>();
  private loaded = false;

  constructor(private readonly prefix: string) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get(draftId: string): Row | null {
    this.load();
    return this.rows.get(draftId) ?? null;
  }

  /** Every kept row, by draft. */
  entries(): readonly (readonly [string, Row])[] {
    this.load();
    return [...this.rows];
  }

  set(draftId: string, row: Row) {
    this.load();
    this.rows.set(draftId, row);
    writeItem(this.prefix + draftId, JSON.stringify(row));
    this.tell();
  }

  drop(draftId: string) {
    this.load();
    if (!this.rows.delete(draftId)) return;
    removeItem(this.prefix + draftId);
    this.tell();
  }

  private tell() {
    for (const listener of this.listeners) listener();
  }

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    for (const key of keys(this.prefix)) {
      const raw = readItem(key);
      if (raw === null) continue;
      try {
        const row: Row = JSON.parse(raw);
        this.rows.set(key.slice(this.prefix.length), row);
      } catch {
        removeItem(key);
      }
    }
  }
}
