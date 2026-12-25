import { useCallback, useSyncExternalStore } from "react";
import { useTranscript } from "../context";

/** Rows the person opened or closed, newest last. An untouched row costs nothing here. */
const choices = new Map<string, boolean>();
const listeners = new Map<string, Set<() => void>>();
const LIMIT = 400;

function choose(key: string, open: boolean) {
  choices.delete(key);
  choices.set(key, open);
  for (const listener of listeners.get(key) ?? []) listener();
  if (choices.size <= LIMIT) return;
  // A row on screen keeps its place: only one nothing is watching is dropped.
  for (const old of choices.keys()) {
    if (listeners.has(old)) continue;
    choices.delete(old);
    break;
  }
}

function subscribe(key: string, listener: () => void) {
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key);
  };
}

/**
 * Whether a row of this chat is open. It outlives the row, so scrolling away
 * and back finds it as it was left.
 */
export function useOpen(id: string): readonly [boolean, () => void] {
  return useOpenFrom(id, false);
}

/** `useOpen` for a row that a setting may open. The person's own tap wins. */
export function useOpenFrom(
  id: string,
  startsOpen: boolean,
): readonly [boolean, () => void] {
  const { chat, holdPlace } = useTranscript();
  const key = `${chat.id}:${id}`;
  const choice = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(key, listener), [key]),
    () => choices.get(key),
  );
  const open = choice ?? startsOpen;
  const toggle = useCallback(() => {
    holdPlace();
    choose(key, !open);
  }, [holdPlace, key, open]);
  return [open, toggle];
}

/** Opens a row of a chat from outside it, as a search does. */
export function openRow(chatId: string, id: string) {
  choose(`${chatId}:${id}`, true);
}

/** The step a search or a link has just landed on. */
export interface Landing {
  readonly blockId: string;
  /** The step and every row it stands in. */
  readonly path: ReadonlySet<string>;
}

const LANDED_MS = 2_500;
let landing: Landing | null = null;
let leaving: ReturnType<typeof setTimeout> | null = null;
const watching = new Set<() => void>();

function setLanding(next: Landing | null) {
  landing = next;
  for (const listener of watching) listener();
}

/** Marks one step for a moment, wherever it is drawn. */
export function landOn(blockId: string, rows: readonly string[]) {
  if (leaving !== null) clearTimeout(leaving);
  leaving = setTimeout(() => {
    leaving = null;
    setLanding(null);
  }, LANDED_MS);
  setLanding({ blockId, path: new Set([...rows, blockId]) });
}

function watch(listener: () => void) {
  watching.add(listener);
  return () => {
    watching.delete(listener);
  };
}

/** The landing, where `holds` says it is inside. Others never draw for it. */
export function useLanding(
  holds: (landing: Landing) => boolean,
): Landing | null {
  return useSyncExternalStore(watch, () =>
    landing !== null && holds(landing) ? landing : null,
  );
}
