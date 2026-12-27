import { createContext, useContext, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ChatDockRequestsLine } from "@/components/chat/chat-dock-compact-context";
import type { OpenRequestEntry } from "@/components/chat/open-requests-text";
import type { ChildChatRequest } from "@/components/chat/use-open-chat-requests";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/** The open requests as the dock's line shows them. */
export interface OpenRequestsShown {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
  readonly line: ChatDockRequestsLine;
}

/**
 * The request the person went to. It is kept by the request, so another one
 * settling never moves the place, and with where it stood, so that once it
 * settles itself the next step goes on from there.
 */
export interface OpenRequestPlace {
  readonly entry: OpenRequestEntry;
  /** Where it stands, or stood as it settled, and among how many. */
  readonly at: number;
  readonly of: number;
  /** Counts the landings up, so going to the same request again shows. */
  readonly landing: number;
  /**
   * - `open`: it is the current one, and waits on the person.
   * - `answered`: the person answered it here. It stays the current one for
   *   the moment before the chat goes on to the next.
   * - `past`: it has settled and nothing is current. Only the next step reads
   *   the place.
   */
  readonly phase: "open" | "answered" | "past";
}

interface ShownState {
  readonly shown: OpenRequestsShown | null;
  readonly place: OpenRequestPlace | null;
  /** The child's request whose card stood above the message box last. */
  readonly stoodRequestId: string | null;
}

/**
 * Where a chat's lower surfaces receive its open requests from the reader
 * (`OpenRequestsReader`), which is mounted only where they can be answered:
 * the composer's place, and the question cards that stand in it. The chat's
 * tile holds it, so the transcript can mark the current request too. A store,
 * not state, so the reader's own reads (every request feed in the window)
 * re-render only it, and the surfaces only when what they show changes.
 */
export interface OpenRequestsShownSlot {
  readonly store: StoreApi<ShownState>;
  readonly epicId: string;
  readonly chatId: string;
}

export const OpenRequestsShownContext =
  createContext<OpenRequestsShownSlot | null>(null);

const nothingShown = (): ShownState => ({
  shown: null,
  place: null,
  stoodRequestId: null,
});
const NOTHING_SHOWN = createStore<ShownState>(nothingShown);

/**
 * The slot of the tile this is drawn in, or, in the tile itself and in lower
 * surfaces drawn without one, a slot of its own for as long as it stands.
 */
export function useOpenRequestsShownSlot(
  epicId: string,
  chatId: string,
): OpenRequestsShownSlot {
  const above = useContext(OpenRequestsShownContext);
  const [store] = useState(() => createStore<ShownState>(nothingShown));
  return useMemo(
    () => above ?? { store, epicId, chatId },
    [above, store, epicId, chatId],
  );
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

/** Whether `blockId` draws the current request. */
export function useIsCurrentRequest(blockId: string): boolean {
  const slot = useContext(OpenRequestsShownContext);
  return useStore(slot === null ? NOTHING_SHOWN : slot.store, (state) => {
    const current = currentPlace(state.place);
    return current !== null && current.entry.request.blockId === blockId;
  });
}

/** The place while its request is the current one, else `null`. */
export function currentPlace(
  place: OpenRequestPlace | null,
): OpenRequestPlace | null {
  return place === null || place.phase === "past" ? null : place;
}

/**
 * Whether the conversation stands at the current request. A child's card is
 * above the message box, so the conversation stands anywhere.
 */
export function isConversationAtRequest(
  place: OpenRequestPlace | null,
): boolean {
  const current = currentPlace(place);
  return current !== null && current.entry.child === null;
}

/**
 * "2 of 5" while one of several requests is the current one, else `null`: one
 * open on its own has no place to tell.
 */
export function placeWords(place: OpenRequestPlace | null): string | null {
  const current = currentPlace(place);
  return current === null || current.of === 1
    ? null
    : `${current.at + 1} of ${current.of}`;
}

/** Makes no request the current one: the line counts them all again. */
export function leaveRequests(slot: OpenRequestsShownSlot | null): void {
  if (slot !== null) slot.store.setState({ place: null });
}

/** Keeps the chat where it is after an answer: it no longer goes on by itself. */
export function stayAfterAnswer(slot: OpenRequestsShownSlot | null): void {
  if (slot === null) return;
  slot.store.setState((state) =>
    state.place?.phase === "answered"
      ? { place: { ...state.place, phase: "past" } }
      : state,
  );
}

/** Where `place` stands among `entries`, or -1 while its request is not open. */
export function placeIndex(
  entries: ReadonlyArray<OpenRequestEntry>,
  place: OpenRequestPlace | null,
): number {
  if (place === null) return -1;
  const { id } = place.entry.request;
  return entries.findIndex((entry) => entry.request.id === id);
}

/**
 * The child's request whose card stands above the message box, or `null`.
 * While the person steps through the requests it is the current one's, when
 * that is a child's, and stays while its answer is shown. At rest it is the
 * first child's, but the one already standing stays while it is open: another
 * that opens never takes its place under the person's hands. A phone has no
 * room for one at rest and shows none.
 */
export function standingChild(
  state: ShownState,
  phone: boolean,
): ChildChatRequest | null {
  const { place, stoodRequestId } = state;
  const entries = state.shown?.entries ?? [];
  if (place?.phase === "answered") return place.entry.child;
  const at = placeIndex(entries, place);
  if (at !== -1) return entries[at].child;
  if (phone || (place !== null && entries.length > 1)) return null;
  const children = entries.flatMap(({ child }) =>
    child === null ? [] : [child],
  );
  return (
    children.find(({ request }) => request.id === stoodRequestId) ??
    children.at(0) ??
    null
  );
}

/** {@link standingChild} of the chat this is drawn in. */
export function useStandingChild(): ChildChatRequest | null {
  const slot = useContext(OpenRequestsShownContext);
  const phone = useIsMobileViewport();
  return useStore(slot === null ? NOTHING_SHOWN : slot.store, (state) =>
    standingChild(state, phone),
  );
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
