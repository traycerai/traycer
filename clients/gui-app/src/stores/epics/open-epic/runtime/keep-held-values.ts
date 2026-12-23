import { isRecord } from "@/lib/editor/prosemirror-json";
import { isPlainObject } from "@/lib/query/query-key-hash";

/**
 * `next`, with every part equal to the same part of `held` given back as the
 * object already held, so `===` says what changed. A value equal throughout
 * is `held` itself.
 *
 * It copies only what holds a replaced part. `replaceEqualDeep` answers the
 * same but copies every container on the way, and a large task's tables have
 * thousands of rows of which one changed.
 */
export function keepHeldValues<T>(held: unknown, next: T): T;
export function keepHeldValues(held: unknown, next: unknown): unknown {
  if (Object.is(held, next)) return held;
  if (Array.isArray(held) && Array.isArray(next)) return keepItems(held, next);
  if (!isRecord(held) || !isRecord(next)) return next;
  if (!isPlainObject(held) || !isPlainObject(next)) return next;
  return keepFields(held, next);
}

function keepItems(
  held: readonly unknown[],
  next: readonly unknown[],
): readonly unknown[] {
  let same = held.length === next.length;
  let copy: unknown[] | null = null;
  for (let index = 0; index < next.length; index += 1) {
    const item = keepHeldValues(held[index], next[index]);
    if (!Object.is(item, held[index])) same = false;
    if (Object.is(item, next[index])) continue;
    copy ??= [...next];
    copy[index] = item;
  }
  return same ? held : (copy ?? next);
}

function keepFields(
  held: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const keys = Object.keys(next);
  let same = Object.keys(held).length === keys.length;
  let copy: Record<string, unknown> | null = null;
  for (const key of keys) {
    const had = Object.hasOwn(held, key);
    const item = had ? keepHeldValues(held[key], next[key]) : next[key];
    if (!had || !Object.is(item, held[key])) same = false;
    if (Object.is(item, next[key])) continue;
    copy ??= { ...next };
    copy[key] = item;
  }
  return same ? held : (copy ?? next);
}
