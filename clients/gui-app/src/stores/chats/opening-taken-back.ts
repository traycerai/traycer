import type { ChatOpeningTranscriptState } from "@traycer/protocol/host/agent/gui/subscribe";

/** The host's words with which what it sent ahead has to go, and why. */
export type OpeningTakenBack = Exclude<
  ChatOpeningTranscriptState,
  "frozen" | "questioned"
>;

/** Whether `word` says what became of the task, which nothing after it undoes. */
export function namesTaskEnd(
  word: OpeningTakenBack | null,
): word is "refused" | "deleted" {
  return word === "refused" || word === "deleted";
}
