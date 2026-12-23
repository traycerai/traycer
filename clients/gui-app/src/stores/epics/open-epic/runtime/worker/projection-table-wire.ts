/**
 * How the projection's tables cross from the worker to the main thread.
 *
 * A structured clone copies a whole table, and main then compares every copied
 * row with the one it holds. A large task has thousands of chats, and one of
 * them moves many times a minute, so a table is posted once and after that
 * only as what moved in it. The projector keeps a row's reference unless the
 * row changed (`deliverInto` rests on the same rule), so a reference tells
 * which rows to send.
 *
 * Both halves sit inside the bridge, next to its only emit and its only
 * delivery. Every publication passes through both, in order, so each patch
 * finds the table it was made against, and the ordering layer and the store
 * still see whole values.
 */
import { replaceEqualDeep } from "@tanstack/react-query";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type { EpicRuntimeProjection } from "../epic-runtime-projection";

/** The slices that hold a row per chat or artifact of the task. */
const TABLE_KEYS = [
  "chats",
  "chatRecords",
  "artifacts",
  "deletedArtifacts",
  "tree",
] as const satisfies readonly (keyof EpicRuntimeProjection)[];

/** A table's columns: rows by id, or a list of ids. */
type Column = Readonly<Record<string, unknown>> | readonly unknown[];
type Table = Readonly<Record<string, Column>>;

type ColumnPatch =
  | { readonly kind: "same" }
  | { readonly kind: "whole"; readonly column: Column }
  | {
      readonly kind: "rows";
      readonly changed: Readonly<Record<string, unknown>>;
      /** Every row's id, in order, when rows were added, removed or moved. */
      readonly ids: readonly string[] | null;
    };

interface TablePatch {
  readonly kind: "table-patch";
  readonly columns: Readonly<Record<string, ColumnPatch>>;
}

function isColumnList(column: Column): column is readonly unknown[] {
  return Array.isArray(column);
}

function isTable(value: unknown): value is Table {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (column) => Array.isArray(column) || isRecord(column),
    )
  );
}

function isTablePatch(value: unknown): value is TablePatch {
  return isRecord(value) && value.kind === "table-patch";
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function columnPatch(last: Column, next: Column): ColumnPatch {
  if (last === next) return { kind: "same" };
  if (isColumnList(next) || isColumnList(last)) {
    return isColumnList(next) && isColumnList(last) && sameItems(last, next)
      ? { kind: "same" }
      : { kind: "whole", column: next };
  }
  const ids = Object.keys(next);
  const moved = ids.filter((id) => last[id] !== next[id]);
  // Most rows moved: the whole column is the smaller message.
  if (moved.length * 2 > ids.length) return { kind: "whole", column: next };
  return {
    kind: "rows",
    changed: Object.fromEntries(moved.map((id) => [id, next[id]])),
    ids: sameItems(Object.keys(last), ids) ? null : ids,
  };
}

/**
 * Told of rows made from the ones held before, and of the ids it replaced.
 * Handed in by main: this module also runs in the worker, which must not hold
 * main's record of them.
 */
type NoteChangedRows = (
  next: Readonly<Record<string, unknown>>,
  from: Readonly<Record<string, unknown>>,
  changed: readonly string[],
) => void;

function patchedColumn(
  last: Column,
  patch: ColumnPatch,
  noteChangedRows: NoteChangedRows,
): Column {
  switch (patch.kind) {
    case "same":
      return last;
    case "whole":
      return replaceEqualDeep(last, patch.column);
    case "rows": {
      const rows: Record<string, unknown> = { ...last };
      const changed: string[] = [];
      for (const [id, row] of Object.entries(patch.changed)) {
        const held = rows[id];
        rows[id] = replaceEqualDeep(held, row);
        if (rows[id] !== held) changed.push(id);
      }
      if (patch.ids !== null)
        return Object.fromEntries(patch.ids.map((id) => [id, rows[id]]));
      if (changed.length === 0) return last;
      if (!isColumnList(last)) noteChangedRows(rows, last, changed);
      return rows;
    }
  }
}

function tablePatch(last: Table, next: Table): TablePatch {
  return {
    kind: "table-patch",
    columns: Object.fromEntries(
      Object.entries(next).map(([name, column]) => [
        name,
        columnPatch(last[name], column),
      ]),
    ),
  };
}

function patchedTable(
  last: Table,
  patch: TablePatch,
  noteChangedRows: NoteChangedRows,
): Table {
  return Object.fromEntries(
    Object.entries(patch.columns).map(([name, column]) => [
      name,
      patchedColumn(last[name], column, noteChangedRows),
    ]),
  );
}

export interface ProjectionTableEncoder {
  /** The message for `value`: a table posted before goes out as a patch. */
  readonly encode: (value: object) => object;
  /** The message did not leave, so what main holds is unknown: post whole. */
  readonly forget: () => void;
}

/**
 * The worker's half. A table counts as posted from its encoding on, not from
 * the end of the emit: a publication made while main handles this one must
 * patch this one's tables.
 */
export function createProjectionTableEncoder(): ProjectionTableEncoder {
  const posted = new Map<string, Table>();
  return {
    encode: (value) => {
      const tables = new Map<string, Table>();
      for (const key of TABLE_KEYS) {
        const table: unknown = Reflect.get(value, key);
        if (isTable(table)) tables.set(key, table);
      }
      const encoded: Record<string, unknown> = { ...value };
      const patches = new Map<Table, TablePatch>();
      for (const [key, table] of tables) {
        const last = posted.get(key);
        // Keys that hold one table must arrive holding one table, so they share
        // one patch, or go whole when they did not hold one table before.
        const shareLast = [...tables].every(
          ([other, held]) => held !== table || posted.get(other) === last,
        );
        if (last === undefined || !shareLast) continue;
        const patch = patches.get(table) ?? tablePatch(last, table);
        patches.set(table, patch);
        encoded[key] = patch;
      }
      for (const [key, table] of tables) posted.set(key, table);
      return encoded;
    },
    forget: () => posted.clear(),
  };
}

/**
 * Main's half: gives back the whole tables the worker published. A row equal
 * to the one held keeps that object, and so does each equal part of a row that
 * changed, so the store's own comparison stops at every row by reference.
 */
export function createProjectionTableDecoder(
  noteChangedRows: NoteChangedRows,
): (value: unknown) => unknown {
  const received = new Map<string, Table>();
  return (value) => {
    if (!isRecord(value)) return value;
    const decoded: Record<string, unknown> = { ...value };
    const tables = new Map<object, Table>();
    for (const key of TABLE_KEYS) {
      const incoming = value[key];
      if (!isTable(incoming) && !isTablePatch(incoming)) continue;
      const last = received.get(key);
      const table =
        tables.get(incoming) ??
        wholeTable(key, last, incoming, noteChangedRows);
      tables.set(incoming, table);
      received.set(key, table);
      decoded[key] = table;
    }
    return decoded;
  };
}

function wholeTable(
  key: string,
  last: Table | undefined,
  incoming: Table | TablePatch,
  noteChangedRows: NoteChangedRows,
): Table {
  if (!isTablePatch(incoming)) return replaceEqualDeep(last, incoming);
  if (last === undefined)
    throw new Error(`[open-epic] a patch of "${key}" came before its table`);
  return patchedTable(last, incoming, noteChangedRows);
}
