import { useEffect, useLayoutEffect, useState } from "react";
import { useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  openingScreenOrdinals,
  type ViewOpening,
} from "@/stores/chats/opening-screen";
import {
  transcriptHydrationGaps,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** How long a lost or late answer keeps a loaded chat from being drawn. */
const FIRST_SCREEN_WAIT_MS = 2_000;

interface FirstScreen {
  readonly chatLoaded: boolean;
  readonly loaded: boolean;
  /** The rows to load, or two `null`s while the index does not name them. */
  readonly fromOrdinal: number | null;
  readonly toOrdinal: number | null;
}

/**
 * Whether the first screen of a view has its rows, so that the view can be
 * drawn without a grey one. Until then it loads them, as the list would once it
 * is drawn. The answer holds for the store: a row that arrives later without
 * its body does not take it back.
 *
 * Unless it `replaces` a view that is on screen, or was until this one was late,
 * a Detailed view is drawn as soon as its newest row is there.
 *
 * Without `current`, what the store holds is not what the view will open on:
 * nothing is judged by it, asked of it or timed from it.
 */
export function useFirstScreenLoaded(
  store: StoreApi<ChatSessionState>,
  opening: ViewOpening,
  replaces: boolean,
  current: boolean,
): boolean {
  // In an object, because a bound store is a function, which `setSettled` would
  // call for the next state.
  const [settled, setSettled] = useState<{
    readonly store: StoreApi<ChatSessionState>;
  } | null>(null);
  const waits = !current || settled?.store !== store;
  const { chatLoaded, loaded, fromOrdinal, toOrdinal } = useStore(
    store,
    useShallow((state) => {
      if (!waits) return NOTHING_TO_LOAD;
      return current ? firstScreenOf(state, opening, replaces) : NOT_HERE_YET;
    }),
  );
  if (waits && loaded) setSettled({ store });

  // A layout effect, so that its end does not take back the range the list
  // reports when it is drawn.
  useLayoutEffect(() => {
    if (loaded || fromOrdinal === null || toOrdinal === null) return;
    store.getState().reportVisibleTranscriptRange({ fromOrdinal, toOrdinal });
    return () => store.getState().reportVisibleTranscriptRange(null);
  }, [fromOrdinal, loaded, store, toOrdinal]);
  useEffect(() => {
    if (loaded || !chatLoaded) return;
    const timer = window.setTimeout(
      () => setSettled({ store }),
      FIRST_SCREEN_WAIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [chatLoaded, loaded, store]);
  return loaded;
}

const NOTHING_TO_LOAD: FirstScreen = {
  chatLoaded: true,
  loaded: true,
  fromOrdinal: null,
  toOrdinal: null,
};

const NOT_HERE_YET: FirstScreen = {
  chatLoaded: false,
  loaded: false,
  fromOrdinal: null,
  toOrdinal: null,
};

function firstScreenOf(
  state: ChatSessionState,
  opening: ViewOpening,
  replaces: boolean,
): FirstScreen {
  const { snapshotLoaded: chatLoaded, transcriptWindow: transcript } = state;
  const unknown = {
    chatLoaded,
    loaded: false,
    fromOrdinal: null,
    toOrdinal: null,
  };
  if (transcript.focused === null && !replaces)
    return chatLoaded ? NOTHING_TO_LOAD : unknown;
  const ordinals = openingScreenOrdinals({
    window: transcript,
    opening,
    screenHeightPx: window.innerHeight,
    exchangePeers: transcript.exchangePeers,
  });
  if (ordinals === null) return unknown;
  const last = ordinals.at(-1);
  if (last === undefined) return { ...unknown, loaded: chatLoaded };
  return {
    chatLoaded,
    loaded:
      chatLoaded &&
      ordinals.every((ordinal) => !drawsGrey(transcript, ordinal)),
    fromOrdinal: ordinals[0],
    toOrdinal: last + 1,
  };
}

/** Whether the row has no body to draw, not even one it was rewritten from. */
function drawsGrey(transcript: TranscriptWindow, ordinal: number): boolean {
  const row: OrdinalRange = { fromOrdinal: ordinal, toOrdinal: ordinal + 1 };
  if (transcriptHydrationGaps(transcript, row).length === 0) return false;
  const rowId = transcript.skeleton[ordinal]?.rowId;
  return (
    rowId === undefined ||
    !transcript.staleSpans.some(({ rowIds }) => rowIds.includes(rowId))
  );
}
