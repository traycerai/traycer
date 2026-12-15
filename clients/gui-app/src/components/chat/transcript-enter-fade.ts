import { createContext, use } from "react";

/**
 * Where the transcript list hands its own element to the chat surface around
 * it, so the surface can fade it in right after the person switched a bot's
 * chat between its conversation and Detailed view. `null` hands it nowhere:
 * every list that is not under such a surface.
 */
export const TranscriptFadeTargetContext = createContext<
  ((node: HTMLElement | null) => void) | null
>(null);

export function useTranscriptFadeTarget():
  | ((node: HTMLElement | null) => void)
  | null {
  return use(TranscriptFadeTargetContext);
}
