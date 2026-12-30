import type { ChatSessionState } from "../chat-session-store";

const held = new WeakMap<
  ChatSessionState["holdJumpTranscriptOrdinal"],
  () => void
>();

/** Steer the same fixture reader to another ordinal, or release its row. */
export function moveJumpHold(
  state: ChatSessionState,
  ordinal: number | null,
): void {
  const { holdJumpTranscriptOrdinal } = state;
  held.get(holdJumpTranscriptOrdinal)?.();
  held.delete(holdJumpTranscriptOrdinal);
  if (ordinal !== null) {
    held.set(holdJumpTranscriptOrdinal, holdJumpTranscriptOrdinal(ordinal));
  }
}

export function setBlockingRead(
  state: ChatSessionState,
  reader: "jump" | "requestFindReadOrdinal",
  ordinal: number | null,
): void {
  if (reader === "jump") moveJumpHold(state, ordinal);
  else state.requestFindReadOrdinal(ordinal);
}
