import { isRecord } from "@/lib/editor/prosemirror-json";
import { isPlainObject } from "@/lib/query/query-key-hash";
import { changedRows } from "./changed-rows";

/**
 * `next`, with every part equal to the same part of `held` given back as the
 * object already held, so `===` says what changed. A value equal throughout
 * is `held` itself.
 *
 * It copies only a container that did change and holds a kept part.
 * `replaceEqualDeep` answers the same but copies every container on the way,
 * and a large task's tables have thousands of rows of which one changed.
 */
export function keepHeldValues<T>(held: unknown, next: T): T;
export function keepHeldValues(held: unknown, next: unknown): unknown {
  if (Object.is(held, next)) return held;
  if (Array.isArray(held) && Array.isArray(next)) return keepItems(held, next);
  if (!isRecord(held) || !isRecord(next)) return next;
  if (!isPlainObject(held) || !isPlainObject(next)) return next;
  return keepFields(held, next, keepHeldValues);
}

/**
 * {@link keepHeldValues} for one slice of the projection. A table's rows that
 * say which of them changed keep every other row already, so they are taken as
 * they are.
 */
export function keepHeldSlice<T>(held: unknown, next: T): T;
export function keepHeldSlice(held: unknown, next: unknown): unknown {
  if (!isRecord(held) || !isRecord(next)) return keepHeldValues(held, next);
  if (!isPlainObject(held) || !isPlainObject(next)) return next;
  return keepFields(held, next, (heldRows, nextRows) =>
    isRecord(heldRows) &&
    isRecord(nextRows) &&
    changedRows(heldRows, nextRows) !== null
      ? nextRows
      : keepHeldValues(heldRows, nextRows),
  );
}

function keepItems(
  held: readonly unknown[],
  next: readonly unknown[],
): readonly unknown[] {
  let same = held.length === next.length;
  let copy: unknown[] | null = null;
  for (let index = 0; index < next.length; index += 1) {
    const item = keepHeldValues(held[index], next[index]);
    if (same) {
      if (Object.is(item, held[index])) continue;
      // The first part that differs: only now is a copy worth making.
      same = false;
      for (let before = 0; before < index; before += 1) {
        if (Object.is(held[before], next[before])) continue;
        copy ??= [...next];
        copy[before] = held[before];
      }
    }
    if (Object.is(item, next[index])) continue;
    copy ??= [...next];
    copy[index] = item;
  }
  return same ? held : (copy ?? next);
}

function keepFields(
  held: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  keep: (held: unknown, next: unknown) => unknown,
): Readonly<Record<string, unknown>> {
  const keys = Object.keys(next);
  let same = Object.keys(held).length === keys.length;
  let copy: Record<string, unknown> | null = null;
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    const had = Object.hasOwn(held, key);
    const item = had ? keep(held[key], next[key]) : next[key];
    if (same) {
      if (had && Object.is(item, held[key])) continue;
      same = false;
      for (const before of keys.slice(0, index)) {
        if (Object.is(held[before], next[before])) continue;
        copy ??= { ...next };
        copy[before] = held[before];
      }
    }
    if (Object.is(item, next[key])) continue;
    copy ??= { ...next };
    copy[key] = item;
  }
  return same ? held : (copy ?? next);
}
