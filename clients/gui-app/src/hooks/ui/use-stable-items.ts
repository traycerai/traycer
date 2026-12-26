import { useState } from "react";

/**
 * `items`, each one the held one for as long as `same` says it has not
 * changed, and the held list itself while no item moved.
 *
 * The per-item form of `useStableValue`, for a list whose rows are memoized on
 * their own identity: one changed item re-renders one row, not all of them.
 * The carry is `useState` for the reason given there.
 */
export function useStableItems<T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  same: (held: T, next: T) => boolean,
): ReadonlyArray<T> {
  const [held, setHeld] = useState(items);
  if (held === items) return held;
  const merged = mergedItems(held, items, same);
  if (merged === held) return held;
  setHeld(merged);
  return merged;
}

/** `next` with each unchanged item the held one; `held` itself when none moved. */
function mergedItems<T extends { readonly id: string }>(
  held: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
  same: (held: T, next: T) => boolean,
): ReadonlyArray<T> {
  const heldById = new Map(held.map((item) => [item.id, item]));
  const merged: T[] = [];
  let moved = held.length !== next.length;
  for (const [index, item] of next.entries()) {
    const previous = heldById.get(item.id);
    const kept =
      previous !== undefined && same(previous, item) ? previous : item;
    if (kept !== held[index]) moved = true;
    merged.push(kept);
  }
  return moved ? merged : held;
}
