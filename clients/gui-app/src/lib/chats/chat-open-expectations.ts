import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import { markTileInstancesUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import { AGENT_NOT_CHECKED_NOTICE } from "@/lib/chats/address-open-notices";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import {
  ruleCanvasWritesWith,
  useEpicCanvasStore,
  type CanvasTiles,
  type CanvasWriteRuling,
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
 *
 * An entry and a tile at its address tagged with another owner are never open
 * together in the task: a filing beside such a tile is refused, and a canvas
 * write that brings one in forfeits the entry and closes the tiles under it in
 * that same write ({@link forfeitOnForeignArrival}). Only tiles that fit the
 * entry (untagged, or tagged with its owner) are ever under it.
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
// Desktop layout writes do not acknowledge a particular canvas revision to
// this store. Keep retired, never-reused instance IDs for this renderer.
const retiredInstances = new Set<string>();
/**
 * The tile instances under each held entry, from the fitting tiles at its
 * address when it was filed on: while unchecked, every fitting one seen there
 * while it is held, less any now tagged with another owner; once checked, the
 * fitting ones there now.
 */
const instancesUnder = new Map<string, Set<string>>();
/**
 * The token each filing holds while its open places the tile: from the install
 * until the open's placing call returns or throws ({@link placeChatOpenTile}),
 * the placement is settled ({@link discardUnplacedChatOpenExpectation}), or
 * the entry ends other than by a forfeit, whichever is first.
 */
const placing = new Map<string, string>();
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
 * state), or was refused by a different entry held there or by a tile there
 * tagged with another owner.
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
 * a different one is held or a tile at the address in any tab of the task is
 * tagged with another owner.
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
  const atAddress = openChatTiles(useEpicCanvasStore.getState()).get(key);
  if (atAddress?.tiles.some((tile) => !fits(tile, expected))) {
    return CHAT_OPEN_EXPECTATION_REFUSED;
  }
  nextToken += 1;
  const token = `expectation-${nextToken}`;
  entries.set(key, { expected, askedText, token, checked: false });
  instancesUnder.set(key, new Set(fittingIds(atAddress, expected)));
  placing.set(key, token);
  watchCanvasOnce();
  notify();
  return { kind: "filed", address, token };
}

function endPlacing(install: ChatOpenExpectationInstall): void {
  if (install.kind !== "filed") return;
  const key = keyOf(install.address);
  if (placing.get(key) === install.token) placing.delete(key);
}

/**
 * Runs the placing call of the open that made `install`, in the step that
 * installed it; however that call returns or throws, a tile at the address is
 * no longer this open's to place after it.
 */
export function placeChatOpenTile<
  Placed extends { readonly placement: TilePlacement },
>(install: ChatOpenExpectationInstall, place: () => Placed): Placed {
  try {
    return place();
  } finally {
    endPlacing(install);
  }
}

/**
 * Settles an open's placement: the filing no longer waits on it, and when the
 * open created no tile the entry it filed is taken back, since the canvas never
 * gains a tile at the address and the close watcher would never drop it. Only
 * the entry this open filed (its token still held), and only while no tile at
 * the address fits the expectation. An entry the open found held or a fitting
 * tile now stands on stays held. A background creation is a tile.
 */
export function discardUnplacedChatOpenExpectation(
  install: ChatOpenExpectationInstall,
  placement: TilePlacement,
): void {
  if (install.kind !== "filed") return;
  endPlacing(install);
  const key = keyOf(install.address);
  if (placement.kind === "created") return;
  const held = entries.get(key);
  if (held?.token !== install.token) return;
  const atAddress = openChatTiles(useEpicCanvasStore.getState()).get(key);
  if (fittingIds(atAddress, held.expected).length > 0) return;
  entries.delete(key);
  instancesUnder.delete(key);
  notify();
}

/**
 * Whether the entry `install` filed is still the one held at its address. An
 * install that filed nothing has nothing to lose.
 */
export function chatOpenInstallStillHeld(
  install: ChatOpenExpectationInstall,
): boolean {
  return (
    install.kind !== "filed" ||
    entries.get(keyOf(install.address))?.token === install.token
  );
}

/**
 * Removes the expectation `token` at the address for a refusal, with the tile
 * instances under it, in one step: no open joins it after this, and a later
 * open there files its own. The refused session's tile `observerInstanceId` is
 * among them when its tag fits the expectation. `announce` tells its readers
 * it is gone, once the refusal has retired `members`. `null` when `token` is
 * no longer the one held.
 */
export function sealRefusedChatOpenExpectation(
  address: ChatOpenAddress,
  token: string,
  observerInstanceId: string,
): {
  readonly members: ReadonlySet<string>;
  readonly announce: () => void;
} | null {
  const key = keyOf(address);
  const held = entries.get(key);
  if (held?.token !== token) return null;
  const now = openChatTiles(useEpicCanvasStore.getState()).get(key);
  const members = new Set(
    instancesUnder.get(key) ?? fittingIds(now, held.expected),
  );
  const observer = now?.tiles.find(
    (tile) => tile.instanceId === observerInstanceId,
  );
  if (observer !== undefined && fits(observer, held.expected)) {
    members.add(observerInstanceId);
  }
  entries.delete(key);
  instancesUnder.delete(key);
  if (placing.get(key) === token) placing.delete(key);
  return { members, announce: notify };
}

interface AddressTile {
  readonly instanceId: string;
  /** The owner the tile's reference is tagged with, as persisted. */
  readonly ownerUserId: string | undefined;
}

interface AddressTiles {
  readonly epicId: string;
  readonly tiles: AddressTile[];
}

/** Every chat tile on every open canvas, by its address key. */
function openChatTiles(state: CanvasTiles): ReadonlyMap<string, AddressTiles> {
  const byKey = new Map<string, AddressTiles>();
  for (const [tabId, canvas] of Object.entries(state.canvasByTabId)) {
    const epicId = state.tabsById[tabId]?.epicId;
    if (canvas === undefined || epicId === undefined) continue;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (tile?.type !== "chat") continue;
      const key = keyOf({ epicId, chatId: tile.id, hostId: tile.hostId });
      const held = byKey.get(key) ?? { epicId, tiles: [] };
      held.tiles.push({
        instanceId: tile.instanceId,
        ownerUserId: tile.ownerUserId,
      });
      byKey.set(key, held);
    }
  }
  return byKey;
}

/** Whether a tile fits `expected`: untagged, or tagged with its owner. */
function fits(tile: AddressTile, expected: ChatOpenExpectation): boolean {
  return (
    tile.ownerUserId === undefined || tile.ownerUserId === expected.ownerUserId
  );
}

function fittingIds(
  at: AddressTiles | undefined,
  expected: ChatOpenExpectation,
): string[] {
  return (at?.tiles ?? [])
    .filter((tile) => fits(tile, expected))
    .map((tile) => tile.instanceId);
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
  instanceIds.forEach((id) => retiredInstances.add(id));
  markTileInstancesUnrestorable(instanceIds);
  queueMicrotask(() => {
    useEpicCanvasStore.getState().retireChatTileInstances(epicId, instanceIds);
  });
}

/**
 * Brings the instances under `key`'s entry up to a canvas change: an unchecked
 * entry adds the fitting ones on either side of it and drops any now tagged
 * with another owner, a checked one keeps the fitting ones after it.
 */
function recordInstancesUnder(
  key: string,
  before: AddressTiles | undefined,
  after: AddressTiles | undefined,
  entry: ChatOpenExpectationEntry,
): Set<string> {
  if (entry.checked) {
    const now = new Set(fittingIds(after, entry.expected));
    instancesUnder.set(key, now);
    return now;
  }
  const seen = instancesUnder.get(key) ?? new Set<string>();
  for (const id of [
    ...fittingIds(before, entry.expected),
    ...fittingIds(after, entry.expected),
  ]) {
    seen.add(id);
  }
  for (const tile of after?.tiles ?? []) {
    if (!fits(tile, entry.expected)) seen.delete(tile.instanceId);
  }
  instancesUnder.set(key, seen);
  return seen;
}

/**
 * Rules on a canvas write the store accepted, before it is published: every
 * held entry whose address the write gives a tile tagged with another owner is
 * forfeited. The ordinary tile wins. The entry is sealed here, without telling
 * its readers yet, and the tiles under it leave every canvas in the same write
 * (an unchecked entry's: every fitting tile seen while it was held, those this
 * write closes included, less any now tagged with another owner; a checked
 * one's: the fitting tiles still there), so no reader of the arriving tile ever
 * sees the entry. A filing whose open is still placing and whose entry is gone
 * loses the tiles that write adds at its address, so it never places one
 * unpinned. Readers hear of the forfeit, with one notice per entry, once the
 * write is published. Nothing is scanned while no entry is held.
 */
function forfeitOnForeignArrival(
  previous: CanvasTiles,
  candidate: CanvasTiles,
): CanvasWriteRuling | null {
  if (entries.size === 0 && placing.size === 0) return null;
  const after = openChatTiles(candidate);
  let beforeTiles: ReadonlyMap<string, AddressTiles> | null = null;
  const before = (key: string): AddressTiles | undefined =>
    (beforeTiles ??= openChatTiles(previous)).get(key);
  const retire: Array<{
    readonly epicId: string;
    readonly members: ReadonlySet<string>;
  }> = [];
  const forfeited: string[] = [];
  for (const [key, entry] of [...entries]) {
    const now = after.get(key);
    if (
      now === undefined ||
      now.tiles.every((tile) => fits(tile, entry.expected))
    ) {
      continue;
    }
    retire.push({
      epicId: now.epicId,
      members: forfeitedMembers(key, entry, now, before(key)),
    });
    entries.delete(key);
    instancesUnder.delete(key);
    forfeited.push(entry.token);
  }
  for (const key of placing.keys()) {
    const now = after.get(key);
    if (entries.has(key) || now === undefined) continue;
    const placed = untaggedArrivals(now, before(key));
    if (placed.size > 0) retire.push({ epicId: now.epicId, members: placed });
  }
  if (retire.length === 0) return null;
  for (const { members } of retire) {
    members.forEach((id) => retiredInstances.add(id));
  }
  return { retire, afterPublish: () => announceForfeits(forfeited) };
}

/**
 * The tiles a forfeited entry closes: a checked one's fitting tiles still
 * there; an unchecked one's fitting tiles seen while it was held, before this
 * write and in it, less any now tagged with another owner.
 */
function forfeitedMembers(
  key: string,
  entry: ChatOpenExpectationEntry,
  now: AddressTiles,
  before: AddressTiles | undefined,
): Set<string> {
  const members = new Set(fittingIds(now, entry.expected));
  if (entry.checked) return members;
  for (const id of [
    ...(instancesUnder.get(key) ?? []),
    ...fittingIds(before, entry.expected),
  ]) {
    members.add(id);
  }
  for (const tile of now.tiles) {
    if (!fits(tile, entry.expected)) members.delete(tile.instanceId);
  }
  return members;
}

/** The untagged tiles a write adds at an address. */
function untaggedArrivals(
  now: AddressTiles,
  before: AddressTiles | undefined,
): Set<string> {
  const had = new Set(before?.tiles.map((tile) => tile.instanceId));
  return new Set(
    now.tiles
      .filter(
        (tile) => tile.ownerUserId === undefined && !had.has(tile.instanceId),
      )
      .map((tile) => tile.instanceId),
  );
}

/** Tells readers the forfeited entries are gone, with one notice each. */
function announceForfeits(tokens: readonly string[]): void {
  if (tokens.length === 0) return;
  notify();
  for (const token of tokens) {
    toast.error(AGENT_NOT_CHECKED_NOTICE, {
      id: `address-open-refused:${token}`,
    });
  }
}

let watchingCanvas = false;

/**
 * From the first filing on, puts every accepted canvas write to
 * {@link forfeitOnForeignArrival} and drops an entry when the canvas loses its
 * last fitting tile at the entry's address. Only a tile that was open and is
 * now gone drops one: an entry filed for a tile not opened yet waits for it.
 */
function watchCanvasOnce(): void {
  if (watchingCanvas) return;
  watchingCanvas = true;
  ruleCanvasWritesWith(forfeitOnForeignArrival, retiredInstances);
  useEpicCanvasStore.subscribe((state, previous) => {
    if (
      entries.size === 0 ||
      (state.canvasByTabId === previous.canvasByTabId &&
        state.tabsById === previous.tabsById)
    ) {
      return;
    }
    const before = openChatTiles(previous);
    const after = openChatTiles(state);
    let dropped = false;
    for (const [key, entry] of [...entries]) {
      const seen = recordInstancesUnder(
        key,
        before.get(key),
        after.get(key),
        entry,
      );
      const lastTiles = before.get(key);
      if (
        fittingIds(lastTiles, entry.expected).length === 0 ||
        fittingIds(after.get(key), entry.expected).length > 0
      ) {
        continue;
      }
      entries.delete(key);
      instancesUnder.delete(key);
      if (placing.get(key) === entry.token) placing.delete(key);
      dropped = true;
      if (!entry.checked && lastTiles !== undefined) {
        retireUncheckedInstances(lastTiles.epicId, seen);
      }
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
  instancesUnder.set(
    key,
    new Set(
      fittingIds(
        openChatTiles(useEpicCanvasStore.getState()).get(key),
        held.expected,
      ),
    ),
  );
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
export function publicIdsEqual(a: string, b: string): boolean {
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
  placing.clear();
  retiredInstances.clear();
  nextToken = 0;
  notify();
}
