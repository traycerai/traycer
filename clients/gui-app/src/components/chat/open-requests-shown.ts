import { createContext, useContext, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ChatDockRequestsLine } from "@/components/chat/chat-dock-compact-context";
import {
  entryBlockId,
  type ChildRequestEntry,
  type OpenRequestEntry,
} from "@/components/chat/open-requests-text";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { TakeBackJump } from "@/stores/chats/chat-transcript-jump-store";

/** The open requests as the dock's line shows them. */
export interface OpenRequestsShown {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
  readonly line: ChatDockRequestsLine;
}

/**
 * The request the person went to. It is kept by the request, so another one
 * settling never moves the place, and with the requests it stood among, so
 * that once it settles itself the next step goes on from there.
 */
export interface OpenRequestPlace {
  readonly entry: OpenRequestEntry;
  /** The open requests, or those that were as it settled, and where it stands
   *  among them. */
  readonly among: ReadonlyArray<OpenRequestEntry>;
  readonly at: number;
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
  /** The person's own answer to it, from the moment they send it. */
  readonly answer: OwnAnswer | null;
  /** The person has moved the conversation themselves since landing here, or
   *  since they sent their answer. */
  readonly scrolled: boolean;
  /** For a request the chat went on to by itself, until the person does
   *  something: stops the chat where it is, and goes back to the settled
   *  request it came from unless this one is already in view. */
  readonly takeBack: (() => void) | null;
  /** Stops the conversation on its way here, or `null` for a child's request,
   *  which it does not go to. */
  readonly stopJump: TakeBackJump | null;
}

interface OwnAnswer {
  /** The requests that followed as it was sent, in order: the chat goes on to
   *  the first still open, never to one that opened later. */
  readonly next: ReadonlyArray<OpenRequestEntry>;
  /** The person has turned to something else since, so the chat stays. */
  readonly stay: boolean;
}

interface ShownState {
  readonly shown: OpenRequestsShown | null;
  readonly place: OpenRequestPlace | null;
  /** The child's entry whose card stood above the message box last. */
  readonly stoodEntryId: string | null;
  /** Whether the phone's sheet lists the requests (`OpenRequestsSheetChip`). */
  readonly sheetOpen: boolean;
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
  stoodEntryId: null,
  sheetOpen: false,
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

/** Whether the phone's sheet lists the open requests. */
export function useRequestsSheetOpen(): boolean {
  const slot = useContext(OpenRequestsShownContext);
  return useStore(
    slot === null ? NOTHING_SHOWN : slot.store,
    (state) => state.sheetOpen,
  );
}

/** Whether `blockId` draws the current request. */
export function useIsCurrentRequest(blockId: string): boolean {
  const slot = useContext(OpenRequestsShownContext);
  return useStore(slot === null ? NOTHING_SHOWN : slot.store, (state) => {
    const current = currentPlace(state.place);
    return current !== null && entryBlockId(current.entry) === blockId;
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
  return current === null || current.among.length === 1
    ? null
    : `${current.at + 1} of ${current.among.length}`;
}

/** Makes no request the current one: the line counts them all again, and a
 *  jump still on its way to one is taken back. */
export function leaveRequests(slot: OpenRequestsShownSlot | null): void {
  if (slot === null) return;
  slot.store.getState().place?.stopJump?.();
  slot.store.setState({ place: null });
}

/** Changes what is kept about the current place, where there is one. */
export function updatePlace(
  slot: OpenRequestsShownSlot,
  change: (place: OpenRequestPlace) => Partial<OpenRequestPlace>,
): void {
  slot.store.setState((state) =>
    state.place === null
      ? state
      : { place: { ...state.place, ...change(state.place) } },
  );
}

/** The person turned to something else after their answer: the chat stays,
 *  also when it is already on its way to a request that is not loaded yet. */
export function stayAfterAnswer(slot: OpenRequestsShownSlot): void {
  slot.store.getState().place?.takeBack?.();
  const answer = slot.store.getState().place?.answer ?? null;
  if (answer === null || answer.stay) return;
  updatePlace(slot, () => ({ answer: { ...answer, stay: true } }));
}

/** The person moved the conversation themselves: a wheel, a touch, a scroll
 *  key or the scrollbar, never the app's own scroll. */
export function noteReaderMoved(slot: OpenRequestsShownSlot | null): void {
  if (slot === null) return;
  stayAfterAnswer(slot);
  if (slot.store.getState().place?.scrolled === false)
    updatePlace(slot, () => ({ scrolled: true }));
}

/** Where `place` stands among `entries`, or -1 while its request is not open. */
export function placeIndex(
  entries: ReadonlyArray<OpenRequestEntry>,
  place: OpenRequestPlace | null,
): number {
  return place === null ? -1 : firstOpen(entries, [place.entry]);
}

/** Where the first of `wanted` that is still open stands among `entries`, or
 *  -1 when none is. */
export function firstOpen(
  entries: ReadonlyArray<OpenRequestEntry>,
  wanted: ReadonlyArray<OpenRequestEntry>,
): number {
  for (const { id } of wanted) {
    const at = entries.findIndex((entry) => entry.id === id);
    if (at !== -1) return at;
  }
  return -1;
}

/**
 * The child's request whose card stands above the message box, or `null`.
 * While the person steps through the requests it is the current one's, when
 * that is a child's, and stays while its answer is shown. An approval's card
 * shows no answer, so it goes once it is given. At rest it is the
 * first child's, but the one already standing stays while it is open: another
 * that opens never takes its place under the person's hands. A phone has no
 * room for one at rest and shows none.
 */
export function standingChild(
  state: ShownState,
  phone: boolean,
): ChildRequestEntry | null {
  const { place, stoodEntryId } = state;
  const entries = state.shown?.entries ?? [];
  if (place?.phase === "answered") {
    return place.entry.request === null ? null : childEntry(place.entry);
  }
  const at = placeIndex(entries, place);
  if (at !== -1) return childEntry(entries[at]);
  if (phone || (place !== null && entries.length > 1)) return null;
  const children = entries.flatMap((entry) => childEntry(entry) ?? []);
  return (
    children.find(({ id }) => id === stoodEntryId) ?? children.at(0) ?? null
  );
}

function childEntry(entry: OpenRequestEntry): ChildRequestEntry | null {
  return entry.child === null ? null : entry;
}

/** {@link standingChild} of the chat this is drawn in. */
export function useStandingChild(): ChildRequestEntry | null {
  const slot = useContext(OpenRequestsShownContext);
  const phone = useIsMobileViewport();
  return useStore(slot === null ? NOTHING_SHOWN : slot.store, (state) =>
    standingChild(state, phone),
  );
}

/**
 * The index one step from `place`, going round at the ends. Unstepped, Next
 * is the first request and Previous the last. After the current one settled,
 * Next is the first still open of those that followed it, and Previous the
 * last of those before it.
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
  if (delta === 1)
    return Math.max(firstOpen(entries, place.among.slice(place.at + 1)), 0);
  const before = firstOpen(
    entries,
    place.among.slice(0, place.at).toReversed(),
  );
  return before === -1 ? count - 1 : before;
}
