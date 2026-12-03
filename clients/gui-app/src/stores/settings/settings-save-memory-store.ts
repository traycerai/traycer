import { z } from "zod";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { basePersistOptions, settingsSaveMemoryKey } from "@/lib/persist";
import { createRecordMapStorage } from "@/lib/persist/record-map-storage";
import type { SettingsShownCopy } from "@traycer/protocol/host/environment/settings-shown-copy";

/** How long a remembered save waits for its hold before it is forgotten. */
export const SETTINGS_SAVE_MEMORY_TTL_MS = 24 * 60 * 60 * 1000;

/** How many saves are remembered at most; the oldest go first. */
const SETTINGS_SAVE_MEMORY_CAP = 200;

/** Never the value nor its canonical text: a put is matched by {@link valueDigest} alone. */
export interface SettingsSaveMemoryRecord {
  /** A later save of the same item replaces the record, so work begun for the earlier edit finds nothing. */
  readonly editId: string;
  readonly environmentId: string;
  readonly hostId: string;
  readonly sharingGeneration: number;
  readonly kind: string;
  readonly key: string;
  readonly os: string | null;
  readonly operation: "put" | "delete";
  /** SHA-256 of the put value's canonical text; null for a delete. */
  readonly valueDigest: string | null;
  readonly expectedLiveRevision: number | null;
  readonly writtenAt: number;
  /** A new hold revision starts over. */
  readonly unanswered: {
    readonly revision: number;
    readonly tries: number;
  } | null;
  /**
   * Set for a save from an editor that could not read the service: its base
   * comes from the computer's receipt for it, and until then the generation,
   * OS and revision above stand for nothing and no hold matches it.
   */
  readonly receiptBase: SettingsSaveReceiptBase | null;
}

export interface SettingsSaveReceiptBase {
  /** The copy the editor was shown; the receipt's copy must be this one. */
  readonly shownCopy: NonNullable<SettingsShownCopy>;
  /** The OS the save's request names; null where the computer's rows decide it. */
  readonly statedOs: string | null;
}

/** The base a receipt gives a save that awaited it. */
export interface SettingsSaveBaseFromReceipt {
  readonly sharingGeneration: number;
  readonly os: string | null;
  readonly expectedLiveRevision: number | null;
}

interface SettingsSaveMemoryState {
  readonly records: Readonly<Record<string, SettingsSaveMemoryRecord>>;
  /** Never persisted: a restart has none. */
  readonly inFlight: Readonly<Record<string, number>>;
  /** Forgets every earlier save of the same item on the same host. */
  readonly remember: (record: SettingsSaveMemoryRecord) => string;
  readonly forget: (id: string) => void;
  /** Gives an awaiting save its base, forgetting every earlier save of the same item on the same host. */
  readonly takeReceiptBase: (
    id: string,
    base: SettingsSaveBaseFromReceipt,
  ) => void;
  readonly noteUnanswered: (id: string, holdRevision: number) => void;
  readonly markSent: (id: string) => void;
  readonly markAnswered: (id: string) => void;
}

function sameItem(
  a: SettingsSaveMemoryRecord,
  b: SettingsSaveMemoryRecord,
): boolean {
  return (
    a.environmentId === b.environmentId &&
    a.hostId === b.hostId &&
    a.kind === b.kind &&
    a.key === b.key &&
    a.os === b.os
  );
}

function newestWithin(
  records: Readonly<Record<string, SettingsSaveMemoryRecord>>,
): Record<string, SettingsSaveMemoryRecord> {
  const entries = Object.entries(records);
  if (entries.length <= SETTINGS_SAVE_MEMORY_CAP) return { ...records };
  return Object.fromEntries(
    entries
      .toSorted(([, a], [, b]) => b.writtenAt - a.writtenAt)
      .slice(0, SETTINGS_SAVE_MEMORY_CAP),
  );
}

export function settingsSaveMemoryRecord(
  records: Readonly<Record<string, SettingsSaveMemoryRecord>>,
  id: string,
): SettingsSaveMemoryRecord | null {
  return Object.hasOwn(records, id) ? records[id] : null;
}

function without(
  map: Readonly<Record<string, number>>,
  id: string,
): Record<string, number> {
  const { [id]: _removed, ...rest } = map;
  return rest;
}

/** A record kept before version 2: its base came from the service. */
const recordBeforeReceiptBaseSchema = z.object({
  editId: z.string(),
  environmentId: z.string(),
  hostId: z.string(),
  sharingGeneration: z.number(),
  kind: z.string(),
  key: z.string(),
  os: z.string().nullable(),
  operation: z.enum(["put", "delete"]),
  valueDigest: z.string().nullable(),
  expectedLiveRevision: z.number().nullable(),
  writtenAt: z.number(),
  unanswered: z.object({ revision: z.number(), tries: z.number() }).nullable(),
});

function withNoReceiptBase(
  persisted: unknown,
): Record<string, SettingsSaveMemoryRecord> {
  const parsed = z
    .object({ records: z.record(z.string(), z.unknown()) })
    .safeParse(persisted);
  if (!parsed.success) return {};
  const records: Record<string, SettingsSaveMemoryRecord> = {};
  for (const [id, record] of Object.entries(parsed.data.records)) {
    const kept = recordBeforeReceiptBaseSchema.safeParse(record);
    if (kept.success) records[id] = { ...kept.data, receiptBase: null };
  }
  return records;
}

// Kept per account, record by record, so a window that read earlier never erases another window's newer saves.
export const useSettingsSaveMemoryStore = create<SettingsSaveMemoryState>()(
  persist(
    (set) => ({
      records: {},
      inFlight: {},
      remember: (record) => {
        const id = record.editId;
        set((state) => ({
          records: newestWithin({
            ...Object.fromEntries(
              Object.entries(state.records).filter(
                ([, held]) => !sameItem(held, record),
              ),
            ),
            [id]: record,
          }),
        }));
        return id;
      },
      forget: (id) =>
        set((state) => {
          if (!Object.hasOwn(state.records, id)) return state;
          const { [id]: _forgotten, ...records } = state.records;
          return { records };
        }),
      takeReceiptBase: (id, base) =>
        set((state) => {
          const record = settingsSaveMemoryRecord(state.records, id);
          if (record === null || record.receiptBase === null) return state;
          const based: SettingsSaveMemoryRecord = {
            ...record,
            ...base,
            receiptBase: null,
          };
          return {
            records: {
              ...Object.fromEntries(
                Object.entries(state.records).filter(
                  ([held, other]) => held === id || !sameItem(other, based),
                ),
              ),
              [id]: based,
            },
          };
        }),
      noteUnanswered: (id, holdRevision) =>
        set((state) => {
          const record = settingsSaveMemoryRecord(state.records, id);
          if (record === null) return state;
          const tries =
            record.unanswered?.revision === holdRevision
              ? record.unanswered.tries + 1
              : 1;
          return {
            records: {
              ...state.records,
              [id]: {
                ...record,
                unanswered: { revision: holdRevision, tries },
              },
            },
          };
        }),
      markSent: (id) =>
        set((state) => ({
          inFlight: { ...state.inFlight, [id]: (state.inFlight[id] ?? 0) + 1 },
        })),
      markAnswered: (id) =>
        set((state) => {
          const count = state.inFlight[id] ?? 0;
          return {
            inFlight:
              count <= 1
                ? without(state.inFlight, id)
                : { ...state.inFlight, [id]: count - 1 },
          };
        }),
    }),
    {
      ...basePersistOptions(settingsSaveMemoryKey(null)),
      // 2: a record names whether it awaits its receipt.
      version: 2,
      migrate: (persisted) => ({ records: withNoReceiptBase(persisted) }),
      storage: createJSONStorage(() => createRecordMapStorage("records")),
      partialize: (state) => ({ records: state.records }),
    },
  ),
);
