import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export type Toward = "older" | "newer";

export interface FindResult {
  /** The match on screen, counted from the newest. Null before there is one. */
  readonly at: number | null;
  /** The list item that match is in. Null while it is being read. */
  readonly key: string | null;
  readonly count: number;
  /** Older messages are still unread, so `count` can grow. */
  readonly more: boolean;
  readonly searching: boolean;
}

interface Find {
  /** The chat being searched. One at a time: only one chat is on screen. */
  readonly chatId: string | null;
  readonly query: string;
  readonly matchCase: boolean;
  readonly result: FindResult;
  readonly step: (toward: Toward) => void;
}

export const NOTHING_FOUND: FindResult = {
  at: null,
  key: null,
  count: 0,
  more: false,
  searching: false,
};
const CLOSED: Find = {
  chatId: null,
  query: "",
  matchCase: false,
  result: NOTHING_FOUND,
  step: () => undefined,
};

export const findStore = createStore<Find>(() => CLOSED);

export function openFind(chatId: string): void {
  findStore.setState({ ...CLOSED, chatId });
}

/** Does nothing when another chat's search has replaced this one's. */
export function closeFind(chatId: string): void {
  if (findStore.getState().chatId === chatId) findStore.setState(CLOSED);
}

export function useFinding(chatId: string): boolean {
  return useStore(findStore, (find) => find.chatId === chatId);
}

/** Whether this item of the open chat holds the match the search stands on. */
export function useIsCurrentMatch(key: string): boolean {
  return useStore(findStore, (find) => find.result.key === key);
}
