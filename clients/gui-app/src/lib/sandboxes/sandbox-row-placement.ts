import type { SandboxRowFilter } from "@/lib/sandboxes/sandbox-row-lines";

/** The rows a list shows, in order, and where each held one was when its hold began. */
export interface SandboxRowPlacement {
  readonly filter: SandboxRowFilter;
  readonly shownIds: readonly string[];
  readonly heldAt: ReadonlyMap<string, number>;
}

/**
 * Places the listed rows, holding each one the person is acting on where it
 * was, even once it no longer matches. The rest are the matching rows in
 * their order. A new filter is the person's own change: it ends every place
 * held under the last one, so a held row is then shown only if it matches.
 */
export function placeSandboxRows(
  previous: SandboxRowPlacement | null,
  input: {
    readonly filter: SandboxRowFilter;
    /** The matching rows, sorted, held ones included. */
    readonly matchingIds: readonly string[];
    readonly heldIds: readonly string[];
  },
): SandboxRowPlacement {
  const { filter, matchingIds } = input;
  const last =
    previous !== null && previous.filter === filter ? previous : null;
  const heldAt = new Map<string, number>();
  for (const id of input.heldIds) {
    const began = last?.heldAt.get(id) ?? last?.shownIds.indexOf(id) ?? -1;
    const index = began === -1 ? matchingIds.indexOf(id) : began;
    if (index !== -1) heldAt.set(id, index);
  }
  const shownIds = matchingIds.filter((id) => !heldAt.has(id));
  // From the top down, so each lands on its own index; past the end, last.
  for (const [id, index] of [...heldAt].sort(([, a], [, b]) => a - b)) {
    shownIds.splice(index, 0, id);
  }
  return { filter, shownIds, heldAt };
}

export function samePlacement(
  a: SandboxRowPlacement | null,
  b: SandboxRowPlacement,
): boolean {
  return (
    a !== null &&
    a.filter === b.filter &&
    a.shownIds.length === b.shownIds.length &&
    a.shownIds.every((id, index) => id === b.shownIds[index]) &&
    a.heldAt.size === b.heldAt.size &&
    [...a.heldAt].every(([id, index]) => b.heldAt.get(id) === index)
  );
}
