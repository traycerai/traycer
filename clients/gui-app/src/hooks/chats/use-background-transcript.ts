import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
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
  /** The view on screen has the rows it opens on. */
  readonly loaded: boolean;
}

/** The load behind the view on screen, for {@link useBackgroundTranscriptLoad}. */
export interface BackgroundTranscriptWork extends BackgroundTranscriptSession {
  readonly onScreen: TranscriptIndex;
  /** The view on screen is loaded and drawn. */
  readonly due: boolean;
  /** The load under way, for the reader's scrolls. */
  readonly loadRef: RefObject<BackgroundTranscriptLoad | null>;
}

/** What the list on screen tells the load behind it, and that load. */
export interface BackgroundTranscript {
  /** It has drawn its rows, or has none to draw. */
  readonly onRowsDrawn: () => void;
  /** The person moved it. */
  readonly onReaderScrolled: () => void;
  readonly work: BackgroundTranscriptWork;
}

/**
 * Follows the list on screen for the load of the chat's other view. Nothing is
 * due before the list has drawn, after a switch either, and a load under way
 * gives way to the person ({@link loadTranscriptInBackground}).
 */
export function useBackgroundTranscript(
  input: BackgroundTranscriptInput,
): BackgroundTranscript {
  const { store, transcripts, exchangePeers, readOpening, onScreen } = input;
  const [drawn, setDrawn] = useState<TranscriptIndex | null>(null);
  const loadRef = useRef<BackgroundTranscriptLoad | null>(null);
  const onRowsDrawn = useCallback(() => setDrawn(onScreen), [onScreen]);
  const onReaderScrolled = useCallback(
    () => loadRef.current?.readerScrolled(),
    [],
  );
  const due = input.loaded && drawn === onScreen;
  return {
    onRowsDrawn,
    onReaderScrolled,
    work: {
      store,
      transcripts,
      exchangePeers,
      readOpening,
      onScreen,
      due,
      loadRef,
    },
  };
}

/**
 * Loads the other view of a chat behind the one on screen while that is shown.
 * Apart from the hook above, so that a change of `shown` does not draw the tile.
 */
export function useBackgroundTranscriptLoad(
  work: BackgroundTranscriptWork,
  shown: boolean,
): void {
  const { store, transcripts, exchangePeers, onScreen, loadRef } = work;
  const readOpening = useEffectEvent(work.readOpening);
  const loads = shown && work.due;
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
  }, [exchangePeers, loadRef, loads, onScreen, store, transcripts]);
}
