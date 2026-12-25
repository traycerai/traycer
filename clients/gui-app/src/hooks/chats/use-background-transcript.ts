import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  loadTranscriptInBackground,
  type BackgroundTranscriptLoad,
  type BackgroundTranscriptSession,
} from "@/stores/chats/background-transcript";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";

interface BackgroundTranscriptInput extends BackgroundTranscriptSession {
  /** The view on screen; the other one loads behind it. */
  readonly onScreen: TranscriptIndex;
  readonly shown: boolean;
}

/** What the list on screen tells the load behind it. */
export interface BackgroundTranscriptSignals {
  /** It has drawn its rows, or has none to draw. */
  readonly onRowsDrawn: () => void;
  /** The person moved it. */
  readonly onReaderScrolled: () => void;
}

/**
 * Loads the other view of a chat behind the one on screen while that is shown.
 * Nothing is asked for before the list has drawn, after a switch either, and a
 * load under way gives way to the person ({@link loadTranscriptInBackground}).
 */
export function useBackgroundTranscript(
  input: BackgroundTranscriptInput,
): BackgroundTranscriptSignals {
  const { store, transcripts, exchangePeers, onScreen, shown } = input;
  const readOpening = useEffectEvent(input.readOpening);
  const [drawn, setDrawn] = useState<TranscriptIndex | null>(null);
  const loadRef = useRef<BackgroundTranscriptLoad | null>(null);
  const loads = shown && drawn === onScreen;
  useEffect(() => {
    if (!loads) return;
    const load = loadTranscriptInBackground(
      { store, transcripts, exchangePeers, readOpening: () => readOpening() },
      onScreen === "focused" ? "detailed" : "focused",
      window.innerHeight,
    );
    loadRef.current = load;
    return () => {
      loadRef.current = null;
      load.stop();
    };
  }, [exchangePeers, loads, onScreen, store, transcripts]);
  const onRowsDrawn = useCallback(() => setDrawn(onScreen), [onScreen]);
  const onReaderScrolled = useCallback(
    () => loadRef.current?.readerScrolled(),
    [],
  );
  return { onRowsDrawn, onReaderScrolled };
}
