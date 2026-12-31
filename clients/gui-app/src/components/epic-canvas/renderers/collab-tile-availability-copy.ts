import type { EpicArtifactRoomAvailability } from "@/stores/epics/open-epic/types";

/**
 * What a collab tile says before its editor exists.
 *
 * Keep the placeholder (`null`) during the wait budget unless the host
 * confirms a refusal or a reconnect. An unanswered subscription can also
 * read as `unavailable` during the measured 100–1400 ms before the first
 * body frame on a cold open.
 *
 * `retrying` includes the first open. Only a tile that already bound the
 * body is reconnecting. Leaving `ready` discards the local replica, so
 * that tile returns here and needs to explain why its editor disappeared.
 *
 * A pure function in its own module so the copy can be asserted without a
 * Y.Doc, and so `collab-tile-body.tsx` keeps Fast Refresh (its neighbour
 * `chat-tile-runtime-gate.tsx` exists for the same reason).
 */
export function collabTileNotice(
  availability: EpicArtifactRoomAvailability,
  budgetElapsed: boolean,
  subscribeAnswered: boolean,
  bodyBoundOnce: boolean,
): string | null {
  // Wait for useEpicArtifactBodySubscribeAnswered before reporting refusal.
  if (subscribeAnswered) {
    if (availability === "unavailable") {
      // Says the room is what failed, and does not promise a later load: the
      // host declined to materialize it, which is not a slow network.
      return "This document isn't available right now. It couldn't be opened on its host.";
    }
    if (availability === "retrying" && bodyBoundOnce) {
      // Only a body this tile has already had served can be RE-connecting. A
      // first open reported `retrying` falls through to the placeholder below.
      return "Reconnecting to this document…";
    }
  }
  // Bound the wait even if the host never answers.
  if (budgetElapsed) {
    return "This document hasn't loaded yet.";
  }
  return null;
}
