import { createContext, use } from "react";

/**
 * A short fade the transcript plays as it mounts right after the person
 * switched a bot's chat between its conversation and Detailed view, so the
 * switch reads as one view giving way to the other rather than a jump.
 * `null` everywhere else, including every first open and every remount that
 * is not a switch. `onEnd` is called when the fade has played, so a later
 * remount of the same view does not play it again.
 */
export interface TranscriptEnterFade {
  readonly onEnd: () => void;
}

export const TranscriptEnterFadeContext =
  createContext<TranscriptEnterFade | null>(null);

export function useTranscriptEnterFade(): TranscriptEnterFade | null {
  return use(TranscriptEnterFadeContext);
}
