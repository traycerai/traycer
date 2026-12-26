import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";

/** A feed held whole and drawn live, with `parts` in place of its own. */
export function heldFeedOf(
  parts: Partial<CommGraphHeldFeed>,
): CommGraphHeldFeed {
  return {
    position: null,
    events: [],
    older: "end",
    newer: "end",
    state: "ready",
    opened: true,
    lastArrival: null,
    hosts: [],
    retry: () => undefined,
    endOf: (event) => ({
      isInOtherTask: event.peerEpicId === null ? false : null,
      chat: null,
    }),
    chatOf: () => null,
    ...parts,
  };
}
