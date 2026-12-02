import { useSyncExternalStore } from "react";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";

/**
 * What an open by address expects a chat to be, held in memory only.
 *
 * A chip click that resolved an agent by its public id files the expectation
 * here before it opens the tile, and the chat session reads it when it builds
 * the stream, so the serving host can refuse a chat that is not the named one
 * (`chat.subscribe@1.49`). It never reaches a tile reference, a URL, a log or
 * anything persisted: `ownerUserId` is an account identifier. A tile restored
 * after a reload therefore has none and opens as it always did.
 *
 * Keyed as the chat session is, by task, chat and the chat's own host. The
 * session scope reads an opaque {@link ChatOpenExpectationEntry.token} rather
 * than the expectation, so a new expectation rebuilds the session without the
 * owner ever entering a key.
 *
 * While an entry is held it is also the tile's evidence that the chat exists:
 * the click that filed it had the agent confirmed by the cloud, or found it in
 * the task's own list, so a same-host tile with no record of its own is not
 * read as deleted and may subscribe.
 *
 * An entry lasts while a tile at its address is open: when the last one closes
 * it is dropped, so a later ordinary open of that address states nothing. A
 * tab switch keeps the tile on its canvas and drops nothing.
 */
export interface ChatOpenExpectationEntry {
  readonly expected: ChatOpenExpectation;
  /** The text the chip asked `agent.resolveReference` for, to ask it again. */
  readonly askedText: string;
  readonly token: string;
}

export interface ChatOpenAddress {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

const entries = new Map<string, ChatOpenExpectationEntry>();
const listeners = new Set<() => void>();
let nextToken = 0;

function keyOf(address: ChatOpenAddress): string {
  return [address.epicId, address.chatId, address.hostId].join("\u0000");
}

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Files what the next open of this chat expects, replacing a different earlier
 * one. An equal one is kept with its token: a new token is a new session, and
 * opening the same agent again must not resubscribe a tile already open.
 */
export function setChatOpenExpectation(
  address: ChatOpenAddress,
  expected: ChatOpenExpectation,
  askedText: string,
): void {
  const held = entries.get(keyOf(address));
  if (
    held !== undefined &&
    held.askedText === askedText &&
    held.expected.ownerUserId === expected.ownerUserId &&
    held.expected.publicId === expected.publicId
  ) {
    return;
  }
  nextToken += 1;
  entries.set(keyOf(address), {
    expected,
    askedText,
    token: `expectation-${nextToken}`,
  });
  watchTileClosesOnce();
  notify();
}

type CanvasTiles = Pick<EpicCanvasStore, "tabsById" | "canvasByTabId">;

/** The address keys of every chat tile on every open canvas. */
function openChatTileKeys(state: CanvasTiles): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const [tabId, canvas] of Object.entries(state.canvasByTabId)) {
    const epicId = state.tabsById[tabId]?.epicId;
    if (canvas === undefined || epicId === undefined) continue;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (tile?.type !== "chat") continue;
      keys.add(keyOf({ epicId, chatId: tile.id, hostId: tile.hostId }));
    }
  }
  return keys;
}

/** Whether a chat tile at `address` (task, chat id and bound host) is open. */
export function hasOpenChatTileAt(
  state: CanvasTiles,
  address: ChatOpenAddress,
): boolean {
  return openChatTileKeys(state).has(keyOf(address));
}

let watchingTileCloses = false;

/**
 * Drops an entry when the canvas loses its last tile at the entry's address. Only
 * a tile that was open and is now gone drops one: an entry filed for a tile not
 * opened yet waits for it.
 */
function watchTileClosesOnce(): void {
  if (watchingTileCloses) return;
  watchingTileCloses = true;
  useEpicCanvasStore.subscribe((state, previous) => {
    if (
      entries.size === 0 ||
      (state.canvasByTabId === previous.canvasByTabId &&
        state.tabsById === previous.tabsById)
    ) {
      return;
    }
    const before = openChatTileKeys(previous);
    const after = openChatTileKeys(state);
    let dropped = false;
    for (const key of [...entries.keys()]) {
      if (before.has(key) && !after.has(key)) {
        entries.delete(key);
        dropped = true;
      }
    }
    if (dropped) notify();
  });
}

/**
 * Forgets the expectation for this chat: after the host refused it, so a later
 * ordinary open of the same chat id is not held to an expectation that failed.
 */
export function clearChatOpenExpectation(address: ChatOpenAddress): void {
  if (entries.delete(keyOf(address))) notify();
}

export function readChatOpenExpectation(
  address: ChatOpenAddress,
): ChatOpenExpectationEntry | null {
  return entries.get(keyOf(address)) ?? null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChatOpenExpectation(
  address: ChatOpenAddress,
): ChatOpenExpectationEntry | null {
  const key = keyOf(address);
  return useSyncExternalStore(subscribe, () => entries.get(key) ?? null);
}

export function __resetChatOpenExpectationsForTests(): void {
  entries.clear();
  nextToken = 0;
  notify();
}
