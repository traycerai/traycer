import { useCallback, useEffect, useState } from "react";
import type { StoreApi } from "zustand";
import { loadTranscriptInBackground } from "@/stores/chats/background-transcript";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";

/**
 * Loads the other view of a chat behind the one on screen while that is shown.
 * `other` is `null` for a chat with one view. Returns what the list calls once
 * it has drawn its rows, or has none to draw: nothing is asked for before.
 */
export function useBackgroundTranscript(input: {
  /** The chat's session with the window of the view on screen. */
  readonly store: StoreApi<ChatSessionState>;
  readonly transcripts: ChatTranscriptViews | undefined;
  readonly other: TranscriptIndex | null;
  readonly shown: boolean;
}): () => void {
  const { store, transcripts, other, shown } = input;
  const [drawn, setDrawn] = useState(false);
  const loads = shown && drawn;
  useEffect(() => {
    if (!loads || other === null) return;
    return loadTranscriptInBackground(
      { store, transcripts },
      other,
      window.innerHeight,
    );
  }, [loads, other, store, transcripts]);
  return useCallback(() => setDrawn(true), []);
}
