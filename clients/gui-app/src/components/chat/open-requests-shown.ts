import { createContext, useContext, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ChatDockRequestsLine } from "@/components/chat/chat-dock-compact-context";
import type { OpenRequestEntry } from "@/components/chat/open-requests-text";

/** The open requests as the dock's line shows them. */
export interface OpenRequestsShown {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
  readonly line: ChatDockRequestsLine;
}

interface ShownState {
  readonly shown: OpenRequestsShown | null;
}

/**
 * Where a chat's lower surfaces receive its open requests from the reader
 * (`OpenRequestsReader`), which is mounted only where they can be answered:
 * the composer's place, and the question cards that stand in it. A store, not
 * state, so the reader's own reads (every request feed in the window) re-render
 * only it, and the surfaces only when what they show changes.
 */
export interface OpenRequestsShownSlot {
  readonly store: StoreApi<ShownState>;
  readonly epicId: string;
  readonly chatId: string;
}

export const OpenRequestsShownContext =
  createContext<OpenRequestsShownSlot | null>(null);

const NOTHING_SHOWN = createStore<ShownState>(() => ({ shown: null }));

/** A slot for one chat's lower surfaces, kept for as long as they stand. */
export function useOpenRequestsShownSlot(
  epicId: string,
  chatId: string,
): OpenRequestsShownSlot {
  const [store] = useState(() =>
    createStore<ShownState>(() => ({ shown: null })),
  );
  return useMemo(() => ({ store, epicId, chatId }), [store, epicId, chatId]);
}

/** The open requests the line shows, or `null` while it shows none. */
export function useOpenRequestsShown(): OpenRequestsShown | null {
  const slot = useContext(OpenRequestsShownContext);
  return useStore(
    slot === null ? NOTHING_SHOWN : slot.store,
    (state) => state.shown,
  );
}
