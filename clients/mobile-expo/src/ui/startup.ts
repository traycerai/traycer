import type { Computer } from "../client";

// The shared selection authority breaks ties between hosts on the same route
// by their stable identifier.
export function orderHosts<Item extends Pick<Computer, "hostId">>(
  computers: readonly Item[],
  preferred: string | null,
): Item[] {
  return [...computers].sort(
    (a, b) =>
      Number(b.hostId === preferred) - Number(a.hostId === preferred) ||
      (a.hostId < b.hostId ? -1 : a.hostId > b.hostId ? 1 : 0),
  );
}
