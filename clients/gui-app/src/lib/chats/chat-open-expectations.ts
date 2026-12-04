import { useSyncExternalStore } from "react";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import { markTileInstancesUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";

/**
 * What an open by address expects a chat to be, held in memory only.
 *
 * An open that resolved an agent by its public id installs the expectation
 * here in the step that places its tile, and the chat session reads it when it builds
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
  /**
   * Whether a serving peer at `chat.subscribe@1.49` or later has accepted an
   * open stating this expectation. Until then every open is pinned at 1.49;
   * after it, a session rebuilt for a peer whose line is verified below 1.49
   * (the server pool for a chat at rest) goes unpinned, without the
   * expectation, and states it again on a 1.49 line.
   */
  readonly checked: boolean;
}

export interface ChatOpenAddress {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

const entries = new Map<string, ChatOpenExpectationEntry>();
/**
 * The tile instances under each held entry, from the tiles at its address when
 * it was filed on: while unchecked, every one seen there while it is held; once
 * checked, the ones there now.
 */
const instancesUnder = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let nextToken = 0;

function keyOf(address: ChatOpenAddress): string {
  return [address.epicId, address.chatId, address.hostId].join("\u0000");
}

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * What one open's install did at its address: filed the entry (under that
 * token), left the address as it was (an equal entry held, or nothing to
 * state), or was refused by a different entry held there.
 */
export type ChatOpenExpectationInstall =
  | {
      readonly kind: "filed";
      readonly address: ChatOpenAddress;
      readonly token: string;
    }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused" };

export const CHAT_OPEN_EXPECTATION_UNCHANGED: ChatOpenExpectationInstall = {
  kind: "unchanged",
};

export const CHAT_OPEN_EXPECTATION_REFUSED: ChatOpenExpectationInstall = {
  kind: "refused",
};

/**
 * Holds `expected` at the address for an open about to be placed, called in
 * the same synchronous step that places it, and the only write that files one:
 * files it when none is held (a tile that closed since the open was decided
 * took its entry with it), keeps an equal one as it is (token, asked text,
 * checked state and the public id's spelling as first filed: a new token is a
 * new session, and opening the same agent again must not resubscribe a tile
 * already open; public ids are equal ignoring letter case), and refuses when
 * a different one is held.
 */
export function installChatOpenExpectation(
  address: ChatOpenAddress,
  expected: ChatOpenExpectation,
  askedText: string,
): ChatOpenExpectationInstall {
  const key = keyOf(address);
  const held = entries.get(key);
  if (held !== undefined) {
    const samePublicId =
      held.expected.publicId === null || expected.publicId === null
        ? held.expected.publicId === expected.publicId
        : publicIdsEqual(held.expected.publicId, expected.publicId);
    return held.expected.ownerUserId === expected.ownerUserId && samePublicId
      ? CHAT_OPEN_EXPECTATION_UNCHANGED
      : CHAT_OPEN_EXPECTATION_REFUSED;
  }
  nextToken += 1;
  const token = `expectation-${nextToken}`;
  entries.set(key, { expected, askedText, token, checked: false });
  instancesUnder.set(key, instancesAt(key));
  watchTileClosesOnce();
  notify();
  return { kind: "filed", address, token };
}

/**
 * Takes back the entry an open filed when that open created no tile: the
 * canvas never gains a tile at the address, so the close watcher would never
 * drop it. Only the entry this open filed (its token still held), and only
 * while no tile at the address is open: an entry the open found held, or one
 * a tile now stands on, is never touched. A background creation is a tile.
 */
export function discardUnplacedChatOpenExpectation(
  install: ChatOpenExpectationInstall,
  placement: TilePlacement,
): void {
  if (install.kind !== "filed" || placement.kind === "created") return;
  const key = keyOf(install.address);
  if (entries.get(key)?.token !== install.token) return;
  if (openChatTileInstances(useEpicCanvasStore.getState()).has(key)) return;
  entries.delete(key);
  instancesUnder.delete(key);
  notify();
}

/**
 * Removes the expectation `token` at the address for a refusal, with the tile
 * instances under it, in one step: no open joins it after this, and a later
 * open there files its own. `announce` tells its readers it is gone, once the
 * refusal has retired `members`. `null` when `token` is no longer the one held.
 */
export function sealRefusedChatOpenExpectation(
  address: ChatOpenAddress,
  token: string,
): {
  readonly members: ReadonlySet<string>;
  readonly announce: () => void;
} | null {
  const key = keyOf(address);
  if (entries.get(key)?.token !== token) return null;
  const members = instancesUnder.get(key) ?? instancesAt(key);
  entries.delete(key);
  instancesUnder.delete(key);
  return { members, announce: notify };
}

type CanvasTiles = Pick<EpicCanvasStore, "tabsById" | "canvasByTabId">;

interface AddressTiles {
  readonly epicId: string;
  readonly instanceIds: string[];
}

/** Every chat tile on every open canvas, by its address key. */
function openChatTileInstances(
  state: CanvasTiles,
): ReadonlyMap<string, AddressTiles> {
  const byKey = new Map<string, AddressTiles>();
  for (const [tabId, canvas] of Object.entries(state.canvasByTabId)) {
    const epicId = state.tabsById[tabId]?.epicId;
    if (canvas === undefined || epicId === undefined) continue;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (tile?.type !== "chat") continue;
      const key = keyOf({ epicId, chatId: tile.id, hostId: tile.hostId });
      const held = byKey.get(key) ?? { epicId, instanceIds: [] };
      held.instanceIds.push(tile.instanceId);
      byKey.set(key, held);
    }
  }
  return byKey;
}

/**
 * Retires the instances an unchecked entry was held for once its last tile has
 * gone, so none comes back from a reopen or Back/Forward unchecked. They are
 * unrestorable from this call on; the store write that removes their payloads
 * is deferred out of the canvas store's notification, which it writes to.
 */
function retireUncheckedInstances(
  epicId: string,
  instanceIds: ReadonlySet<string>,
): void {
  markTileInstancesUnrestorable(instanceIds);
  queueMicrotask(() => {
    useEpicCanvasStore.getState().retireChatTileInstances(epicId, instanceIds);
  });
}

/** The chat tile instances at `key` on the canvas now. */
function instancesAt(key: string): Set<string> {
  return new Set(
    openChatTileInstances(useEpicCanvasStore.getState()).get(key)?.instanceIds,
  );
}

/**
 * Brings the instances under `key`'s entry up to a canvas change: an unchecked
 * entry adds those on either side of it, a checked one keeps those after it.
 */
function recordInstancesUnder(
  key: string,
  before: AddressTiles | undefined,
  after: AddressTiles | undefined,
  checked: boolean,
): Set<string> {
  if (checked) {
    const now = new Set(after?.instanceIds);
    instancesUnder.set(key, now);
    return now;
  }
  const seen = instancesUnder.get(key) ?? new Set<string>();
  for (const id of [
    ...(before?.instanceIds ?? []),
    ...(after?.instanceIds ?? []),
  ]) {
    seen.add(id);
  }
  instancesUnder.set(key, seen);
  return seen;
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
    const before = openChatTileInstances(previous);
    const after = openChatTileInstances(state);
    let dropped = false;
    for (const [key, entry] of [...entries]) {
      const seen = recordInstancesUnder(
        key,
        before.get(key),
        after.get(key),
        entry.checked,
      );
      const lastTiles = before.get(key);
      if (lastTiles === undefined || after.has(key)) continue;
      entries.delete(key);
      instancesUnder.delete(key);
      dropped = true;
      if (!entry.checked) retireUncheckedInstances(lastTiles.epicId, seen);
    }
    if (dropped) notify();
  });
}

/**
 * Records that a 1.49 peer accepted an open stating the expectation `token`.
 * A later expectation at the address is not marked by an earlier one's open.
 */
export function markChatOpenExpectationChecked(
  address: ChatOpenAddress,
  token: string,
): void {
  const key = keyOf(address);
  const held = entries.get(key);
  if (held === undefined || held.token !== token || held.checked) return;
  entries.set(key, { ...held, checked: true });
  instancesUnder.set(key, instancesAt(key));
  notify();
}

/**
 * Gives a checked expectation `token` a new token, so its session is rebuilt:
 * a session pinned at 1.49 keeps that pin across its own reconnects, and a
 * checked expectation's rebuilt session is not pinned. Asked only when the
 * serving peer's `chat.subscribe` line is verified below 1.49.
 */
export function reissueCheckedChatOpenExpectation(
  address: ChatOpenAddress,
  token: string,
): void {
  const key = keyOf(address);
  const held = entries.get(key);
  if (held === undefined || held.token !== token || !held.checked) return;
  nextToken += 1;
  entries.set(key, { ...held, token: `expectation-${nextToken}` });
  notify();
}

export function readChatOpenExpectation(
  address: ChatOpenAddress,
): ChatOpenExpectationEntry | null {
  return entries.get(keyOf(address)) ?? null;
}

/**
 * Whether an open that states no expectation of its own may stand on `held`,
 * the one filed at its address (`null`: none is). It may only when `held`
 * names the open's owner and, where both state one, its public id (letter
 * case ignored); anything else contradicts it, and the open places nothing.
 */
export function openAgreesWithHeldExpectation(
  held: ChatOpenExpectation | null,
  opened: ChatOpenExpectation,
): boolean {
  if (held === null) return true;
  if (held.ownerUserId !== opened.ownerUserId) return false;
  return (
    held.publicId === null ||
    opened.publicId === null ||
    publicIdsEqual(held.publicId, opened.publicId)
  );
}

/** Public ids name one agent whatever their letter case; storage ids do not. */
function publicIdsEqual(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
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

/** {@link useChatOpenExpectation} for an address that may be absent. */
export function useHeldChatOpenExpectation(
  address: ChatOpenAddress | null,
): ChatOpenExpectationEntry | null {
  const key = address === null ? null : keyOf(address);
  return useSyncExternalStore(subscribe, () =>
    key === null ? null : (entries.get(key) ?? null),
  );
}

export function __resetChatOpenExpectationsForTests(): void {
  entries.clear();
  instancesUnder.clear();
  nextToken = 0;
  notify();
}
