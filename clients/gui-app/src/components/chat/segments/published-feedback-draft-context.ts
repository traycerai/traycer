import { createContext } from "react";

/**
 * How a feedback-draft card in a published copy is drawn; nothing else in
 * the copy reads it. The copy cannot send the draft:
 * - `"read-only"`: the card says the session is read-only, with no Send or
 *   Skip;
 * - `"held"`: one's own copy whose resting sandbox the composer wakes, where
 *   the session is not read-only, so the card keeps its controls disabled
 *   with no line;
 * - `"unavailable"`: one's own copy whose computer cannot be reached; the
 *   controls stay disabled and the card says the draft waits for it.
 *
 * `null` outside a published copy.
 */
export type PublishedFeedbackDraft = "read-only" | "held" | "unavailable";

export const PublishedFeedbackDraftContext =
  createContext<PublishedFeedbackDraft | null>(null);
