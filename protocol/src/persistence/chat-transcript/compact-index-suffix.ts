import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import {
  outsideArrivalSchema,
  rowSkeletonEntrySchemaV176,
  type RowSkeletonEntry,
} from "./row-skeleton";

export const MAX_COMPACT_INDEX_ROWS = 8192;

// Keep the validation limits identical to those of full entries. A dictionary
// entry describes all repeated fields, including the optional minimap preview.
const placeSchema = lazySchema(() => {
  const a = outsideArrivalSchema.shape;
  const e = rowSkeletonEntrySchemaV176.shape;
  return z.tuple([
    a.provider,
    a.placeId,
    a.name,
    a.category,
    a.count,
    a.replyable,
    a.activity,
    e.focusedClass.unwrap().nullable(),
    e.preview.unwrap().nullable(),
    z.boolean(),
  ]);
});
const arrivalSchema = lazySchema(() => {
  const a = outsideArrivalSchema.shape;
  const e = rowSkeletonEntrySchemaV176.shape;
  return z.tuple([
    a.messageId,
    z.number().int(),
    e.byteLength,
    e.bodyDigest,
    z.number().int().nonnegative(),
    a.conversation,
  ]);
});

export const compactIndexSuffixSchema = lazySchema(() =>
  z
    .object({
      fromOrdinal: z.number().int().nonnegative(),
      indexRevision: z.number().int().nonnegative(),
      places: z.array(placeSchema).max(MAX_COMPACT_INDEX_ROWS),
      rows: z
        .array(z.union([arrivalSchema, rowSkeletonEntrySchemaV176]))
        .min(1)
        .max(MAX_COMPACT_INDEX_ROWS),
    })
    .refine(({ places, rows }) => {
      if (places.length > rows.length) return false;
      let time = 0;
      for (const row of rows) {
        if (!Array.isArray(row)) {
          time = row.createdAt;
          continue;
        }
        time += row[1];
        if (row[4] >= places.length || !Number.isSafeInteger(time))
          return false;
      }
      return true;
    }),
);

export type CompactIndexSuffix = z.infer<typeof compactIndexSuffixSchema>;
type Place = z.infer<typeof placeSchema>;
type Row = CompactIndexSuffix["rows"][number];

/** Rows travel newest first so a host can stop at any byte limit. A delta
 * always refers to the immediately newer row, including a full entry. */
export function expandCompactIndexSuffix(suffix: CompactIndexSuffix) {
  const { fromOrdinal, indexRevision, places, rows } = suffix;
  const entries = new Array<RowSkeletonEntry>(rows.length);
  let time = 0;
  for (const [i, row] of rows.entries()) {
    const position = rows.length - i - 1;
    if (!Array.isArray(row)) {
      time = row.createdAt;
      entries[position] = row;
      continue;
    }
    const [rowId, delta, byteLength, bodyDigest, place, conversation] = row;
    const [
      provider,
      placeId,
      name,
      category,
      count,
      replyable,
      activity,
      focusedClass,
      preview,
      stamped,
    ] = places[place];
    time += delta;
    entries[position] = {
      rowId,
      createdAt: time,
      role: "user",
      byteLength,
      bodyDigest,
      ...(preview === null ? {} : { preview }),
      outside: {
        kind: "arrival",
        provider,
        placeId,
        name,
        conversation,
        messageId: rowId,
        category,
        count,
        replyable,
        activity,
        ...(stamped ? { at: time } : {}),
      },
      ...(focusedClass === null ? {} : { focusedClass }),
    };
  }
  return { base: null, indexRevision, fromOrdinal, entries };
}

const rowFields = new Set([
  "rowId",
  "createdAt",
  "role",
  "byteLength",
  "bodyDigest",
  "preview",
  "focusedClass",
  "outside",
]);
const arrivalFields = new Set([
  "kind",
  "provider",
  "placeId",
  "name",
  "conversation",
  "messageId",
  "category",
  "count",
  "replyable",
  "activity",
  "at",
]);

function compactRow(
  entry: RowSkeletonEntry,
  newer: number,
  intern: (place: Place) => number,
): Row {
  const a = entry.outside;
  const delta = entry.createdAt - newer;
  if (
    a?.kind !== "arrival" ||
    entry.role !== "user" ||
    entry.rowId !== a.messageId ||
    (a.at !== undefined && a.at !== entry.createdAt) ||
    !Number.isSafeInteger(delta) ||
    newer + delta !== entry.createdAt ||
    !Number.isSafeInteger(entry.createdAt) ||
    Object.keys(entry).some((k) => !rowFields.has(k)) ||
    Object.keys(a).some((k) => !arrivalFields.has(k))
  )
    return entry;
  const key = intern([
    a.provider,
    a.placeId,
    a.name,
    a.category,
    a.count,
    a.replyable,
    a.activity,
    entry.focusedClass ?? null,
    entry.preview ?? null,
    a.at !== undefined,
  ]);
  return [
    entry.rowId,
    delta,
    entry.byteLength,
    entry.bodyDigest,
    key,
    a.conversation,
  ];
}

export interface CompactIndexSuffixBuilder {
  append(entry: RowSkeletonEntry): void;
  byteLength(count: number): number;
  result(count: number): CompactIndexSuffix;
}

export function createCompactIndexSuffix(
  rowCount: number,
  indexRevision: number,
): CompactIndexSuffixBuilder {
  const places: Place[] = [];
  const ids = new Map<string, number>();
  const rows: Row[] = [];
  const prefixes: { bytes: number; places: number }[] = [];
  const overhead =
    utf8ByteLength(
      JSON.stringify({ fromOrdinal: 0, indexRevision, places: [], rows: [] }),
    ) - 1;
  let bytes = overhead;
  let newer = 0;

  function intern(place: Place): number {
    const key = JSON.stringify(place);
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const id = places.length;
    bytes += utf8ByteLength(key) + (id ? 1 : 0);
    places.push(place);
    ids.set(key, id);
    return id;
  }

  function prefix(count: number) {
    const size = prefixes[count - 1];
    if (!size) throw new RangeError("Invalid compact index prefix length");
    return size;
  }

  return {
    append(entry) {
      if (rows.length >= MAX_COMPACT_INDEX_ROWS || rows.length >= rowCount)
        throw new RangeError("Compact index is full");
      const row = compactRow(entry, newer, intern);
      newer = entry.createdAt;
      bytes += utf8ByteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
      rows.push(row);
      prefixes.push({ bytes, places: places.length });
    },
    byteLength(count) {
      return prefix(count).bytes + String(rowCount - count).length;
    },
    result(count) {
      return {
        fromOrdinal: rowCount - count,
        indexRevision,
        places: places.slice(0, prefix(count).places),
        rows: rows.slice(0, count),
      };
    },
  };
}
