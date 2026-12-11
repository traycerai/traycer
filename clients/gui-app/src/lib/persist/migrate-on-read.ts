import { desktopPreferencesBridged } from "@/lib/persist/preference-storage";

/** A store's persist version and its translation of every older record to it. */
export interface PersistMigration {
  readonly version: number;
  /** Synchronous, and answers the record's state as it is stored: plain JSON. */
  readonly migrate: (persisted: unknown, version: number) => unknown;
}

interface StringStorage {
  getItem(name: string): string | null;
  setItem(name: string, value: string): void;
  removeItem(name: string): void;
}

/**
 * `storage` with an older record translated as it is read on the desktop, so
 * zustand reads the current version and never writes the migration back on
 * its own: a read is no edit, and that write would replace a record another
 * window, or a clear, changed since. The translation runs on every load until
 * a real edit writes the current version. On the web and the phone the record
 * is read as stored, and zustand migrates and writes it back as before. The
 * store keeps the same `version` and `migrate` in its options.
 */
export function migrateOnRead(
  storage: StringStorage,
  migration: PersistMigration,
): StringStorage {
  return {
    getItem: (name) => {
      const raw = storage.getItem(name);
      if (raw === null || !desktopPreferencesBridged()) return raw;
      let envelope: unknown;
      try {
        envelope = JSON.parse(raw);
      } catch {
        return raw;
      }
      if (
        typeof envelope !== "object" ||
        envelope === null ||
        !("version" in envelope) ||
        typeof envelope.version !== "number" ||
        envelope.version === migration.version
      ) {
        return raw;
      }
      const state = "state" in envelope ? envelope.state : undefined;
      const migrated = migration.migrate(state, envelope.version);
      // Not translatable here: zustand's own migration takes it, as before.
      if (migrated instanceof Promise) return raw;
      return JSON.stringify({ state: migrated, version: migration.version });
    },
    setItem: (name, value) => {
      storage.setItem(name, value);
    },
    removeItem: (name) => {
      storage.removeItem(name);
    },
  };
}
