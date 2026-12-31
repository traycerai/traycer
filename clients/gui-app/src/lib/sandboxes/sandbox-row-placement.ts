import type { SandboxRowFilter } from "@/lib/sandboxes/sandbox-row-lines";

/** The rows a list shows, in order. */
export interface SandboxRowPlacement {
  readonly filter: SandboxRowFilter;
  /** Items drawn ahead of the rows, which its pages count too. */
  readonly leading: number;
  readonly shownIds: readonly string[];
}

/**
 * Places the listed rows, holding each one the person is acting on where the
 * list last showed it, even once it no longer matches. The rest are the
 * matching rows in their order. A held place counts the leading items, as the
 * pages do; past the end it is the last one, and stays so if rows return, as
 * the page does. A new filter is the person's own change: it ends every place
 * held under the last one, so a held row is then shown only if it matches.
 */
export function placeSandboxRows(
  previous: SandboxRowPlacement | null,
  input: {
    readonly filter: SandboxRowFilter;
    readonly leading: number;
    /** The matching rows, sorted, held ones included. */
    readonly matchingIds: readonly string[];
    readonly heldIds: readonly string[];
  },
): SandboxRowPlacement {
  const { filter, leading, matchingIds } = input;
  const last =
    previous !== null && previous.filter === filter ? previous : null;
  const heldAt = new Map<string, number>();
  for (const id of input.heldIds) {
    const shownAt = last === null ? -1 : last.shownIds.indexOf(id);
    const index =
      last === null || shownAt === -1
        ? matchingIds.indexOf(id)
        : Math.max(0, last.leading + shownAt - leading);
    if (index !== -1) heldAt.set(id, index);
  }
  const shownIds = matchingIds.filter((id) => !heldAt.has(id));
  // From the top down, so each lands on its own index; past the end, last.
  for (const [id, index] of [...heldAt].sort(([, a], [, b]) => a - b)) {
    shownIds.splice(index, 0, id);
  }
  return { filter, leading, shownIds };
}

export function samePlacement(
  a: SandboxRowPlacement | null,
  b: SandboxRowPlacement,
): boolean {
  return (
    a !== null &&
    a.filter === b.filter &&
    a.leading === b.leading &&
    a.shownIds.length === b.shownIds.length &&
    a.shownIds.every((id, index) => id === b.shownIds[index])
  );
}
