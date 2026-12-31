import type { EpicArtifactRoomAvailability } from "@/stores/epics/open-epic/types";

/**
 * What a collab tile says before its editor exists.
 *
 * An unanswered subscription can read as `unavailable` before the first
 * body frame (100–1400 ms measured on cold opens). During the wait budget,
 * show a refusal or reconnect notice only after an answer, which the tile
 * remembers across resets.
 *
 * `retrying` includes first opens. If a previously bound body falls back
 * to this placeholder, explain that it is reconnecting.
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
