import { useCallback, useEffect, useState } from "react";
import {
  loadTranscriptInBackground,
  type BackgroundTranscriptSession,
} from "@/stores/chats/background-transcript";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";

interface BackgroundTranscriptInput extends BackgroundTranscriptSession {
  /** The view on screen; the other one loads behind it. */
  readonly onScreen: TranscriptIndex;
  readonly shown: boolean;
}

/**
 * Loads the other view of a chat behind the one on screen while that is shown.
 * Returns what the list calls once it has drawn its rows, or has none to draw:
 * nothing is asked for before, after a switch either.
 */
export function useBackgroundTranscript(
  input: BackgroundTranscriptInput,
): () => void {
  const { store, transcripts, exchangePeers, onScreen, shown } = input;
  const [drawn, setDrawn] = useState<TranscriptIndex | null>(null);
  const loads = shown && drawn === onScreen;
  useEffect(() => {
    if (!loads) return;
    return loadTranscriptInBackground(
      { store, transcripts, exchangePeers },
      onScreen === "focused" ? "detailed" : "focused",
      window.innerHeight,
    );
  }, [exchangePeers, loads, onScreen, store, transcripts]);
  return useCallback(() => setDrawn(onScreen), [onScreen]);
}
