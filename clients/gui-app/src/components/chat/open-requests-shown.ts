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

/**
 * The request the person stepped to, by id, so one settling never moves the
 * place to another, and where it stood among the open ones, so that when it
 * settles itself the next step goes on from there.
 */
export interface OpenRequestPlace {
  readonly id: string;
  readonly at: number;
}

interface ShownState {
  readonly shown: OpenRequestsShown | null;
  readonly place: OpenRequestPlace | null;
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

const NOTHING_SHOWN = createStore<ShownState>(() => ({
  shown: null,
  place: null,
}));

/** A slot for one chat's lower surfaces, kept for as long as they stand. */
export function useOpenRequestsShownSlot(
  epicId: string,
  chatId: string,
): OpenRequestsShownSlot {
  const [store] = useState(() =>
    createStore<ShownState>(() => ({ shown: null, place: null })),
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

/** The place the person stepped to in this chat's open requests, or `null`. */
export function useOpenRequestPlace(): OpenRequestPlace | null {
  const slot = useContext(OpenRequestsShownContext);
  return useStore(
    slot === null ? NOTHING_SHOWN : slot.store,
    (state) => state.place,
  );
}

/** Where `place` stands among `entries`, or -1 while its request is not open. */
export function placeIndex(
  entries: ReadonlyArray<OpenRequestEntry>,
  place: OpenRequestPlace | null,
): number {
  if (place === null) return -1;
  return entries.findIndex((entry) => entry.request.id === place.id);
}

/**
 * The child's request whose card stands above the message box, or -1. While
 * the person steps through the requests it is the current one's, when that is
 * a child's: answering one brings up no other. At rest, and with one request
 * left, it is the first child's; a phone has no room for that and shows none.
 */
export function standingChildIndex(
  entries: ReadonlyArray<OpenRequestEntry>,
  place: OpenRequestPlace | null,
  phone: boolean,
): number {
  const at = placeIndex(entries, place);
  if (at !== -1) return entries[at].child === null ? -1 : at;
  if (phone || (place !== null && entries.length > 1)) return -1;
  return entries.findIndex((entry) => entry.child !== null);
}

/**
 * The index one step from `place`, going round at the ends. Unstepped, Next
 * is the first request and Previous the last. After the current one settled,
 * Next is the one that followed it and Previous the one before it.
 */
export function steppedIndex(
  entries: ReadonlyArray<OpenRequestEntry>,
  place: OpenRequestPlace | null,
  delta: 1 | -1,
): number {
  const count = entries.length;
  if (place === null) return delta === 1 ? 0 : count - 1;
  const at = placeIndex(entries, place);
  if (at !== -1) return (at + delta + count) % count;
  const after = Math.min(place.at, count);
  return (delta === 1 ? after : after - 1 + count) % count;
}
