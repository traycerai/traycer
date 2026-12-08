import * as Y from "yjs";

/** How many updates one call joins. */
const GROUP_SIZE = 32;

/**
 * `Y.mergeUpdates` for a long list, such as one update for each key of a
 * session. The time of a single call grows with the square of their number, and
 * in groups it does not. The result is the same.
 */
export function joinUpdates(updates: readonly Uint8Array[]): Uint8Array {
  let joined = [...updates];
  while (joined.length > 1) {
    const groups: Uint8Array[] = [];
    for (let at = 0; at < joined.length; at += GROUP_SIZE)
      groups.push(Y.mergeUpdates(joined.slice(at, at + GROUP_SIZE)));
    joined = groups;
  }
  return joined[0];
}
