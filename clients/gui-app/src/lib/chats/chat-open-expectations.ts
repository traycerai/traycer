import { createContext, useMemo, useSyncExternalStore } from "react";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatTitleOwner } from "@/lib/epic-selectors";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type {
  ChatPlacementAuthority,
  ChatPlacementReceipt,
  DeferredChatFiling,
} from "./chat-placement-authority";
import { readChatTileSurfaceOwner } from "./chat-tile-surface-owner";
import { AGENT_OCCUPIED_ADDRESS_NOTICE } from "@/lib/chats/address-open-notices";
import {
  TILE_NOT_PLACED,
  type TilePlacement,
} from "@/stores/epics/canvas/actions";
import {
  __resetRetiredChatTileInstancesForTests,
  markRetiredChatTileInstances,
  noteCreatedChatPlacementsWith,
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
 * (`chat.subscribe@1.49`). The entry itself never reaches a URL, a log or
 * anything persisted: `ownerUserId` is an account identifier. A tile this
 * entry's placement created whose own pool read matched is tagged with the
 * owner, as an ordinary owner-tagged tile is; every other tile restored after
 * a reload has no entry and opens as it always did.
 *
 * A computer's acceptance confirms the address (`checked`): it serves one
 * session per address. A pool match confirms only the instance whose own read
 * matched (`matchedUnder`).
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
 * An entry lasts while an admitted tile is open. Closing the last member
 * drops the entry so an ordinary open at that address starts without it.
 *
 * An entry and a tile at its address tagged with another owner are never open
 * together in the task. Filing requires matching surface evidence for every
 * occupant. A canvas write with an ordinary, unproven arrival forfeits the
 * entry and retires its admitted members before the new canvas is published.
 */
export interface ChatOpenExpectationEntry {
  readonly expected: ChatOpenExpectation;
  /** The text the chip asked `agent.resolveReference` for, to ask it again. */
  readonly askedText: string;
  readonly token: string;
  /**
   * Whether a computer at `chat.subscribe@1.49` or later has accepted an open
   * stating this expectation. Until then every open on a computer is pinned
   * at 1.49; after it, a session rebuilt for a computer whose line is
   * verified below 1.49 goes unpinned and states it again on a 1.49 line. An
   * open on the pool is never pinned and never sets this.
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
/** Admitted instance IDs at each held address, including unchecked history. */
const instancesUnder = new Map<string, Set<string>>();
/** Closed headers retain admission provenance without supplying surface proof. */
const hiddenAdmissions = new Map<
  string,
  { readonly token: string; readonly tiles: ReadonlyMap<string, AddressTile> }
>();

/** Instances whose own pool read matched the held expectation. */
const matchedUnder = new Map<string, Set<string>>();
/** Instances this entry's own placement created, the only ones ever tagged. */
const createdUnder = new Map<string, Set<string>>();
/**
 * Tiles an ownerless or role chip opened with no owner to qualify a pool read
 * by. Renderer memory: a restored tile is an ordinary untagged tile.
 */
const ownerlessReferenceTiles = new Set<string>();

function forgetEntry(key: string): void {
  entries.delete(key);
  instancesUnder.delete(key);
  hiddenAdmissions.delete(key);
  matchedUnder.delete(key);
  createdUnder.delete(key);
}

function confirmedFor(
  key: string,
  entry: ChatOpenExpectationEntry,
  instanceId: string,
): boolean {
  return entry.checked || matchedUnder.get(key)?.has(instanceId) === true;
}

function holdsConfirmation(
  key: string,
  entry: ChatOpenExpectationEntry,
): boolean {
  return entry.checked || (matchedUnder.get(key)?.size ?? 0) > 0;
}
const listeners = new Set<() => void>();
let nextToken = 0;

function keyOf(address: ChatOpenAddress): string {
  return [address.epicId, address.chatId, address.hostId].join("\u0000");
}

let revision = 0;

function notify(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

/** Moves with every change to the held opens and their instances. */
export function readChatOpenExpectationsRevision(): number {
  return revision;
}

/**
 * A fresh filing and an agreed join both carry the token their placement
 * must still hold. An unchanged open states no expectation.
 */
export type ChatOpenExpectationInstall =
  | {
      readonly kind: "filed" | "joined";
      readonly address: ChatOpenAddress;
      readonly token: string;
    }
  | {
      readonly kind: "deferred";
      readonly address: ChatOpenAddress;
      readonly filing: DeferredChatFiling;
    }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused" };

export const CHAT_OPEN_EXPECTATION_UNCHANGED: ChatOpenExpectationInstall = {
  kind: "unchanged",
};

export const CHAT_OPEN_EXPECTATION_REFUSED: ChatOpenExpectationInstall = {
  kind: "refused",
};

function freshEntry(
  expected: ChatOpenExpectation,
  askedText: string,
): ChatOpenExpectationEntry {
  nextToken += 1;
  return {
    expected,
    askedText,
    token: `expectation-${nextToken}`,
    checked: false,
  };
}

function seatEntry(
  key: string,
  entry: ChatOpenExpectationEntry,
  tiles: readonly AddressTile[],
): void {
  entries.set(key, entry);
  instancesUnder.set(key, new Set(tiles.map((tile) => tile.instanceId)));
  watchCanvasOnce();
}

/**
 * A proven occupant's live scope would change on filing. Keep the slot empty
 * until the guarded create has re-read the mounted surfaces in that scope.
 * Empty addresses and held-token joins use the immediate install.
 */
export function deferOccupiedChatOpenExpectation(
  address: ChatOpenAddress,
  expected: ChatOpenExpectation,
  askedText: string,
): ChatOpenExpectationInstall | null {
  const key = keyOf(address);
  if (entries.has(key)) return null;
  const tiles = openChatTiles(useEpicCanvasStore.getState()).get(key)?.tiles;
  if (tiles === undefined || tiles.length === 0) return null;
  if (tiles.some((tile) => !surfaceMatches(tile, expected.ownerUserId))) {
    return CHAT_OPEN_EXPECTATION_REFUSED;
  }
  const entry = freshEntry(expected, askedText);
  let seated = false;
  const filing: DeferredChatFiling = {
    token: entry.token,
    seat: (state) => {
      if (seated || entries.has(key)) return null;
      const occupants = openChatTiles(state).get(key)?.tiles ?? [];
      if (occupants.some((tile) => !surfaceMatches(tile, expected.ownerUserId)))
        return null;
      seatEntry(key, entry, occupants);
      seated = true;
      const isCurrent = () => entries.get(key)?.token === entry.token;
      return {
        isCurrent,
        announce: () => {
          if (isCurrent()) notify();
        },
        rollback: () => {
          if (!isCurrent()) return;
          forgetEntry(key);
          seated = false;
        },
      };
    },
    wasSeated: () => seated,
  };
  return { kind: "deferred", address, filing };
}

/**
 * Holds `expected` at the address for an open about to be placed, called in
 * the same synchronous step that places it, and the only write that files one:
 * files it when none is held (a tile that closed since the open was decided
 * took its entry with it), keeps one that agrees as it is (same owner, and the
 * same public id where both state one: token, asked text, checked state and
 * the public id as first filed stay, since a new token is a new session and
 * opening the same agent again must not resubscribe a tile already open;
 * public ids are equal ignoring letter case), and refuses when one that
 * disagrees is held or any tile at the address lacks matching evidence of the
 * displayed owner.
 */
export function installChatOpenExpectation(
  address: ChatOpenAddress,
  expected: ChatOpenExpectation,
  askedText: string,
): ChatOpenExpectationInstall {
  const key = keyOf(address);
  const tiles =
    openChatTiles(useEpicCanvasStore.getState()).get(key)?.tiles ?? [];
  if (tiles.some((tile) => !surfaceMatches(tile, expected.ownerUserId))) {
    return CHAT_OPEN_EXPECTATION_REFUSED;
  }
  const held = entries.get(key);
  if (held !== undefined) {
    // A null public id on either side states nothing about it: a chip drawn
    // while only the pool served the chat carries none.
    return openAgreesWithHeldExpectation(held.expected, expected)
      ? { kind: "joined", address, token: held.token }
      : CHAT_OPEN_EXPECTATION_REFUSED;
  }
  const entry = freshEntry(expected, askedText);
  seatEntry(key, entry, tiles);
  notify();
  return { kind: "filed", address, token: entry.token };
}

/** Read again at command time and inside the actual guarded placement. */
export function chatPlacementAuthority(args: {
  readonly address: ChatOpenAddress;
  readonly token: string | null;
  readonly ownerUserId: string;
  readonly focusOnly: boolean;
  readonly joinConnection?: true;
  readonly deferredFiling?: DeferredChatFiling;
  readonly checkDestination: ChatPlacementAuthority["allows"];
}): ChatPlacementAuthority {
  const {
    address,
    token,
    ownerUserId,
    focusOnly,
    deferredFiling,
    checkDestination,
  } = args;
  return {
    address,
    token,
    focusOnly,
    ...(deferredFiling === undefined ? {} : { deferredFiling }),
    isCurrent: () =>
      (readChatOpenExpectation(address)?.token ?? null) === token,
    allows: (state, tabId, placement) =>
      (!focusOnly || placement.kind === "focused-existing") &&
      ((deferredFiling !== undefined && placement.kind === "created") ||
        (args.joinConnection === true && placement.kind === "created"
          ? mayJoinChatOpen(state, address, ownerUserId, token)
          : !hasUnprovenChatOccupant(state, address, ownerUserId))) &&
      checkDestination(state, tabId, placement),
  };
}

/** Which token this decision must find when its actual write runs. */
export function chatOpenPlacementBinding(
  install: ChatOpenExpectationInstall,
  heldToken: string | null,
): Pick<ChatPlacementAuthority, "token" | "deferredFiling"> {
  switch (install.kind) {
    case "filed":
    case "joined":
      return { token: install.token };
    case "deferred":
      return { token: null, deferredFiling: install.filing };
    default:
      return { token: heldToken };
  }
}

/** Discard an unplaced fresh filing if the caller throws while opening. */
export function placeChatOpenTile<
  Placed extends { readonly placement: TilePlacement },
>(install: ChatOpenExpectationInstall, place: () => Placed): Placed {
  try {
    return place();
  } catch (error) {
    discardUnplacedChatOpenExpectation(install, TILE_NOT_PLACED);
    throw error;
  }
}

/**
 * Takes back this open's filing when it created no tile and no admitted tile
 * remains on the canvas. An agreed join leaves the existing filing alone.
 */
export function discardUnplacedChatOpenExpectation(
  install: ChatOpenExpectationInstall,
  placement: TilePlacement,
): void {
  if (install.kind !== "filed") return;
  const key = keyOf(install.address);
  if (placement.kind === "created") return;
  const held = entries.get(key);
  if (held?.token !== install.token) return;
  const atAddress = openChatTiles(useEpicCanvasStore.getState()).get(key);
  if (admittedOnCanvas(atAddress, instancesUnder.get(key)).length > 0) return;
  forgetEntry(key);
  notify();
}

/**
 * Whether the entry `install` filed is still the one held at its address. An
 * install that filed nothing has nothing to lose.
 */
export function chatOpenInstallStillHeld(
  install: ChatOpenExpectationInstall,
): boolean {
  if (install.kind === "deferred") {
    return (
      !install.filing.wasSeated() ||
      entries.get(keyOf(install.address))?.token === install.filing.token
    );
  }
  return (
    (install.kind !== "filed" && install.kind !== "joined") ||
    entries.get(keyOf(install.address))?.token === install.token
  );
}

/**
 * Removes the expectation `token` at the address for a refusal, with the tile
 * instances under it, in one step: no open joins it after this, and a later
 * open there files its own. The refused session's tile `observerInstanceId` is
 * must be an admitted member. `announce` tells its readers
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
  const members = new Set(instancesUnder.get(key));
  if (!members.has(observerInstanceId)) return null;
  forgetEntry(key);
  return { members, announce: notify };
}

interface AddressTile extends ChatOpenAddress {
  readonly tabId: string;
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
  return chatTilesOnHeaders(state, state.openTabOrder);
}

function chatTilesOnHeaders(
  state: CanvasTiles,
  tabIds: readonly string[],
): ReadonlyMap<string, AddressTiles> {
  const byKey = new Map<string, AddressTiles>();
  for (const tabId of tabIds) {
    const canvas = state.canvasByTabId[tabId];
    const epicId = state.tabsById[tabId]?.epicId;
    if (canvas === undefined || epicId === undefined) continue;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (tile?.type !== "chat") continue;
      const key = keyOf({ epicId, chatId: tile.id, hostId: tile.hostId });
      const held = byKey.get(key) ?? { epicId, tiles: [] };
      held.tiles.push({
        tabId,
        epicId,
        chatId: tile.id,
        hostId: tile.hostId,
        instanceId: tile.instanceId,
        ownerUserId: tile.ownerUserId,
      });
      byKey.set(key, held);
    }
  }
  return byKey;
}

function surfaceMatches(tile: AddressTile, owner: string): boolean {
  return (
    (tile.ownerUserId === undefined || tile.ownerUserId === owner) &&
    readChatTileSurfaceOwner(tile) === owner
  );
}

export function hasUnprovenChatOccupant(
  state: CanvasTiles,
  address: ChatOpenAddress,
  owner: string,
): boolean {
  return (
    openChatTiles(state)
      .get(keyOf(address))
      ?.tiles.some((tile) => !surfaceMatches(tile, owner)) ?? false
  );
}

/** Unknown surface evidence alone does not identify a conflicting agent. */
export function conflictingChatOpenNotice(
  state: CanvasTiles,
  address: ChatOpenAddress,
  expected: ChatOpenExpectation,
): string | undefined {
  const tiles = openChatTiles(state).get(keyOf(address))?.tiles ?? [];
  const held = readChatOpenExpectation(address);
  const differentOwner = tiles.some((tile) => {
    if (
      tile.ownerUserId !== undefined &&
      tile.ownerUserId !== expected.ownerUserId
    )
      return true;
    const owner = readChatTileSurfaceOwner(tile);
    return owner !== null && owner !== expected.ownerUserId;
  });
  if (
    !differentOwner &&
    openAgreesWithHeldExpectation(held?.expected ?? null, expected)
  ) {
    return undefined;
  }
  return tiles.length === 1
    ? `${AGENT_OCCUPIED_ADDRESS_NOTICE} Close it to open this one.`
    : AGENT_OCCUPIED_ADDRESS_NOTICE;
}

function mayJoinChatOpen(
  state: CanvasTiles,
  address: ChatOpenAddress,
  owner: string,
  token: string | null,
): boolean {
  const key = keyOf(address);
  return (openChatTiles(state).get(key)?.tiles ?? []).every((tile) => {
    if (tile.ownerUserId !== undefined && tile.ownerUserId !== owner)
      return false;
    const surfaceOwner = readChatTileSurfaceOwner(tile);
    if (surfaceOwner !== null && surfaceOwner !== owner) return false;
    return (
      token === null ||
      surfaceOwner === owner ||
      instancesUnder.get(key)?.has(tile.instanceId) === true
    );
  });
}

function admittedOnCanvas(
  at: AddressTiles | undefined,
  admitted: ReadonlySet<string> | undefined,
): string[] {
  return (at?.tiles ?? [])
    .filter((tile) => admitted?.has(tile.instanceId))
    .map((tile) => tile.instanceId);
}

function closedChatTiles(
  state: CanvasTiles,
): ReadonlyMap<string, AddressTiles> {
  const visible = new Set(state.openTabOrder);
  return chatTilesOnHeaders(
    state,
    Object.keys(state.canvasByTabId).filter((tabId) => !visible.has(tabId)),
  );
}

/** A previously admitted tile can still need cleanup in a preserved header. */
function admittedOnClosedHeaders(
  at: AddressTiles | undefined,
  owner: string,
  admitted: ReadonlySet<string>,
): string[] {
  return (at?.tiles ?? [])
    .filter(
      (tile) =>
        admitted.has(tile.instanceId) &&
        (tile.ownerUserId === undefined || tile.ownerUserId === owner),
    )
    .map((tile) => tile.instanceId);
}

function samePreservedOccurrence(
  prior: AddressTile | undefined,
  tile: AddressTile,
): boolean {
  return prior?.tabId === tile.tabId && prior.ownerUserId === tile.ownerUserId;
}

function rejoinsFromPreservedHeader(
  key: string,
  entry: ChatOpenExpectationEntry,
  tile: AddressTile,
): boolean {
  const hidden = hiddenAdmissions.get(key);
  return (
    confirmedFor(key, entry, tile.instanceId) &&
    hidden?.token === entry.token &&
    samePreservedOccurrence(hidden.tiles.get(tile.instanceId), tile)
  );
}

function rememberHiddenAdmissions(
  plan: ArrivalPlan,
  closed: AddressTiles | undefined,
): void {
  if (closed === undefined) {
    hiddenAdmissions.delete(plan.key);
    return;
  }
  const admitted = instancesUnder.get(plan.key);
  const previousOpen = new Map(
    plan.before?.tiles.map((tile) => [tile.instanceId, tile]),
  );
  const hidden = hiddenAdmissions.get(plan.key);
  const previousHidden =
    hidden?.token === plan.entry.token ? hidden.tiles : null;
  const preserved = new Map<string, AddressTile>();
  for (const tile of closed.tiles) {
    if (
      admitted?.has(tile.instanceId) === true &&
      samePreservedOccurrence(
        previousOpen.get(tile.instanceId) ??
          previousHidden?.get(tile.instanceId),
        tile,
      )
    ) {
      preserved.set(tile.instanceId, tile);
    }
  }
  if (preserved.size === 0) hiddenAdmissions.delete(plan.key);
  else
    hiddenAdmissions.set(plan.key, {
      token: plan.entry.token,
      tiles: preserved,
    });
}

interface ArrivalPlan {
  readonly key: string;
  readonly entry: ChatOpenExpectationEntry;
  readonly before: AddressTiles | undefined;
  readonly epicId: string;
  readonly admitted: Set<string>;
  readonly present: ReadonlySet<string>;
  readonly ordinary: Set<string>;
  readonly wasOccupied: boolean;
}

function arrivalPlan(
  key: string,
  entry: ChatOpenExpectationEntry,
  now: AddressTiles,
  prior: {
    readonly before: AddressTiles | undefined;
    readonly receipt: ChatPlacementReceipt | undefined;
  },
): ArrivalPlan {
  const { before, receipt } = prior;
  const admitted = new Set(instancesUnder.get(key));
  const priorTags = new Map(
    before?.tiles.map((tile) => [tile.instanceId, tile.ownerUserId]),
  );
  const wasOccupied = admittedOnCanvas(before, admitted).length > 0;
  const ordinary = new Set<string>();
  const present = new Set<string>();
  for (const tile of now.tiles) {
    const { instanceId, ownerUserId } = tile;
    const owner = entry.expected.ownerUserId;
    const sameOccurrence =
      priorTags.has(instanceId) && priorTags.get(instanceId) === ownerUserId;
    const receipted =
      receipt?.instanceId === instanceId &&
      receipt.token === entry.token &&
      keyOf(receipt.address) === key;
    if (
      (ownerUserId === undefined || ownerUserId === owner) &&
      ((sameOccurrence && admitted.has(instanceId)) ||
        rejoinsFromPreservedHeader(key, entry, tile) ||
        receipted ||
        surfaceMatches(tile, owner))
    ) {
      admitted.add(instanceId);
      present.add(instanceId);
    } else {
      ordinary.add(instanceId);
    }
  }
  return {
    key,
    entry,
    before,
    epicId: now.epicId,
    admitted,
    present,
    ordinary,
    wasOccupied,
  };
}

/** An instance-ID retirement cannot distinguish two simultaneous tags. */
function conflictingTags(tiles: readonly AddressTile[]): boolean {
  const tags = new Map<string, string | undefined>();
  for (const tile of tiles) {
    if (
      tags.has(tile.instanceId) &&
      tags.get(tile.instanceId) !== tile.ownerUserId
    ) {
      return true;
    }
    tags.set(tile.instanceId, tile.ownerUserId);
  }
  return false;
}

function collectArrivalPlans(
  before: ReadonlyMap<string, AddressTiles>,
  after: ReadonlyMap<string, AddressTiles>,
  receipt: ChatPlacementReceipt | undefined,
): {
  readonly plans: readonly ArrivalPlan[];
  readonly protectedIds: ReadonlySet<string>;
} | null {
  const plans: ArrivalPlan[] = [];
  const protectedIds = new Set<string>();
  for (const [key, now] of after) {
    if (entries.has(key)) continue;
    for (const tile of now.tiles) protectedIds.add(tile.instanceId);
  }
  for (const [key, entry] of entries) {
    const prior = before.get(key);
    const now = after.get(key) ?? { epicId: prior?.epicId ?? "", tiles: [] };
    if (conflictingTags(now.tiles)) return null;
    const plan = arrivalPlan(key, entry, now, { before: prior, receipt });
    for (const id of plan.ordinary) protectedIds.add(id);
    plans.push(plan);
  }
  return { plans, protectedIds };
}

function closedHeadersForRuling(
  previous: CanvasTiles,
  candidate: CanvasTiles,
): ReadonlyMap<string, AddressTiles> {
  const needsClosedHeaders =
    previous.openTabOrder !== candidate.openTabOrder ||
    hiddenAdmissions.size > 0 ||
    [...entries].some(([key, entry]) => holdsConfirmation(key, entry));
  return needsClosedHeaders ? closedChatTiles(candidate) : new Map();
}

function confirmedMembershipChanged(
  plan: ArrivalPlan,
  members: ReadonlySet<string>,
): boolean {
  if (!holdsConfirmation(plan.key, plan.entry)) return false;
  const prior = instancesUnder.get(plan.key);
  return (
    prior === undefined ||
    prior.size !== members.size ||
    [...members].some((id) => !prior.has(id))
  );
}

/** Seals affected bindings before the ordinary arrivals can mount. */
function forfeitOnForeignArrival(
  previous: CanvasTiles,
  candidate: CanvasTiles,
  receipt: ChatPlacementReceipt | undefined,
): CanvasWriteRuling | "refused" | null {
  if (entries.size === 0) return null;
  const resolved = collectArrivalPlans(
    openChatTiles(previous),
    openChatTiles(candidate),
    receipt,
  );
  if (resolved === null) return "refused";
  const { plans, protectedIds } = resolved;
  const closed = closedHeadersForRuling(previous, candidate);
  const retire: Array<{ epicId: string; members: ReadonlySet<string> }> = [];
  let membersChanged = false;
  let dropped = false;
  for (const plan of plans) {
    const present = new Set(
      [...plan.present].filter((id) => !protectedIds.has(id)),
    );
    const forfeit = plan.ordinary.size > 0;
    const isConfirmed = (id: string): boolean =>
      confirmedFor(plan.key, plan.entry, id);
    // A confirmed member keeps its place on an open or a preserved header; an
    // unconfirmed one stays under the entry wherever it was admitted, so its
    // retirement reaches every copy of it.
    const eligible = [
      ...[...present].filter(isConfirmed),
      ...admittedOnClosedHeaders(
        closed.get(plan.key),
        plan.entry.expected.ownerUserId,
        plan.admitted,
      ).filter(isConfirmed),
      ...[...plan.admitted].filter((id) => !isConfirmed(id)),
    ];
    const members = new Set(eligible.filter((id) => !protectedIds.has(id)));
    if (!forfeit && (present.size > 0 || !plan.wasOccupied)) {
      rememberHiddenAdmissions(plan, closed.get(plan.key));
      membersChanged ||= confirmedMembershipChanged(plan, members);
      instancesUnder.set(plan.key, members);
      continue;
    }
    // Read before the entry is forgotten: a confirmed member survives as an
    // ordinary tile unless an ordinary arrival forfeited the entry.
    const retiring = forfeit
      ? members
      : new Set([...members].filter((id) => !isConfirmed(id)));
    forgetEntry(plan.key);
    dropped = true;
    markRetiredChatTileInstances(retiring);
    if (retiring.size > 0) {
      retire.push({ epicId: plan.epicId, members: retiring });
    }
  }
  return dropped || membersChanged ? { retire, afterPublish: notify } : null;
}

let watchingCanvas = false;

function watchCanvasOnce(): void {
  if (watchingCanvas) return;
  watchingCanvas = true;
  ruleCanvasWritesWith(forfeitOnForeignArrival);
  noteCreatedChatPlacementsWith(recordCreatedPlacement);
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
  const state = useEpicCanvasStore.getState();
  const admitted = instancesUnder.get(key) ?? new Set<string>();
  instancesUnder.set(
    key,
    new Set([
      ...admittedOnCanvas(openChatTiles(state).get(key), admitted),
      ...admittedOnClosedHeaders(
        closedChatTiles(state).get(key),
        held.expected.ownerUserId,
        admitted,
      ),
    ]),
  );
  notify();
}

/**
 * Records that the pool read of `instanceId`, admitted under the expectation
 * `token`, matched it: task, chat id and owner. Confirms that instance only,
 * never the address: a sibling still waits for its own read, and a later open
 * on a computer stays pinned.
 */
export function markChatOpenInstanceMatched(
  address: ChatOpenAddress,
  token: string,
  instanceId: string,
): void {
  const key = keyOf(address);
  const held = entries.get(key);
  if (held === undefined || held.token !== token) return;
  if (instancesUnder.get(key)?.has(instanceId) !== true) return;
  const matched = matchedUnder.get(key) ?? new Set<string>();
  if (matched.has(instanceId)) return;
  matchedUnder.set(key, new Set([...matched, instanceId]));
  notify();
}

/**
 * Takes one instance that never matched out from under its expectation, for
 * the pool answering another chat. The entry and every other member stay:
 * unlike {@link sealRefusedChatOpenExpectation}, which ends the address's one
 * computer check for all of them. `null` when the instance is not an
 * unconfirmed member under `token`.
 */
export function retireUnmatchedChatOpenInstance(
  address: ChatOpenAddress,
  token: string,
  instanceId: string,
): ReadonlySet<string> | null {
  const key = keyOf(address);
  const held = entries.get(key);
  const admitted = instancesUnder.get(key);
  if (held?.token !== token || admitted?.has(instanceId) !== true) return null;
  if (confirmedFor(key, held, instanceId)) return null;
  const remaining = new Set([...admitted].filter((id) => id !== instanceId));
  markRetiredChatTileInstances([instanceId]);
  if (remaining.size === 0) {
    forgetEntry(key);
    notify();
  } else {
    instancesUnder.set(key, remaining);
  }
  return new Set([instanceId]);
}

function recordCreatedPlacement(receipt: {
  readonly address: ChatOpenAddress;
  readonly token: string;
  readonly instanceId: string;
}): void {
  const key = keyOf(receipt.address);
  if (entries.get(key)?.token !== receipt.token) return;
  const created = createdUnder.get(key) ?? new Set<string>();
  createdUnder.set(key, new Set([...created, receipt.instanceId]));
}

/**
 * The expectation `instanceId` is admitted under while it has not been
 * confirmed, read when its stream client is built: only such a read states
 * the public id.
 */
export function readUnconfirmedChatOpenMember(
  address: ChatOpenAddress,
  instanceId: string,
): ChatOpenExpectationEntry | null {
  const key = keyOf(address);
  const entry = entries.get(key);
  const state = useEpicCanvasStore.getState();
  const tagged = state.openTabOrder.some((tabId) => {
    const tile = state.canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
    return tile?.type === "chat" && tile.ownerUserId !== undefined;
  });
  if (tagged) return null;
  return entry !== undefined &&
    instancesUnder.get(key)?.has(instanceId) === true &&
    !confirmedFor(key, entry, instanceId)
    ? entry
    : null;
}

/** Marks a tile an ownerless or role chip placed with no owner on record. */
export function markOwnerlessReferenceTile(instanceId: string): void {
  ownerlessReferenceTiles.add(instanceId);
}

/** Whether a pool read for this tile has no owner to be qualified by. */
export function isOwnerlessReferenceTile(instanceId: string): boolean {
  return ownerlessReferenceTiles.has(instanceId);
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

export function subscribeChatOpenExpectations(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChatOpenExpectation(
  address: ChatOpenAddress,
): ChatOpenExpectationEntry | null {
  const key = keyOf(address);
  return useSyncExternalStore(
    subscribeChatOpenExpectations,
    () => entries.get(key) ?? null,
  );
}

/**
 * Confirmation belongs to an instance admitted under the held address: by a
 * computer's acceptance of the address, or by that instance's own pool match.
 */
export function useConfirmedChatOpenMember(
  address: ChatOpenAddress,
  instanceId: string | undefined,
): ChatOpenExpectationEntry | null {
  return useSyncExternalStore(subscribeChatOpenExpectations, () =>
    readConfirmedChatOpenMember(address, instanceId),
  );
}

/** {@link useConfirmedChatOpenMember}, read once outside React. */
export function readConfirmedChatOpenMember(
  address: ChatOpenAddress,
  instanceId: string | undefined,
): ChatOpenExpectationEntry | null {
  const key = keyOf(address);
  const entry = entries.get(key);
  return entry !== undefined &&
    instanceId !== undefined &&
    instancesUnder.get(key)?.has(instanceId) === true &&
    confirmedFor(key, entry, instanceId)
    ? entry
    : null;
}

/** The owner a chat tile instance's own confirmed open by address names. */
export function confirmedOwnerOfTile(
  ref: EpicCanvasTileRef,
  epicId: string,
): string | null {
  if (ref.type !== "chat") return null;
  return (
    readConfirmedChatOpenMember(
      { epicId, chatId: ref.id, hostId: ref.hostId },
      ref.instanceId,
    )?.expected.ownerUserId ?? null
  );
}

/**
 * The expectation an instance was admitted under, confirmed or not: the owner
 * its reads are qualified by from placement on.
 */
export function useAdmittedChatOpenMember(
  address: ChatOpenAddress,
  instanceId: string | undefined,
): ChatOpenExpectationEntry | null {
  const key = keyOf(address);
  return useSyncExternalStore(subscribeChatOpenExpectations, () => {
    const entry = entries.get(key);
    return entry !== undefined &&
      instanceId !== undefined &&
      instancesUnder.get(key)?.has(instanceId) === true
      ? entry
      : null;
  });
}

/** Whether this entry's own placement created the instance. */
export function useChatOpenInstanceCreatedHere(
  address: ChatOpenAddress,
  instanceId: string,
): boolean {
  const key = keyOf(address);
  return useSyncExternalStore(
    subscribeChatOpenExpectations,
    () => createdUnder.get(key)?.has(instanceId) === true,
  );
}

function chatTitleOwnerId(
  key: string | null,
  tagOwner: string | undefined,
): string | null {
  return key === null
    ? null
    : (tagOwner ?? entries.get(key)?.expected.ownerUserId ?? null);
}

function chatTitleWithheld(key: string | null, instanceId: string): boolean {
  if (key === null) return false;
  const entry = entries.get(key);
  return (
    entry !== undefined &&
    instancesUnder.get(key)?.has(instanceId) === true &&
    !confirmedFor(key, entry, instanceId)
  );
}

/**
 * The saved tag, else the expectation's owner; withheld while this instance
 * is admitted under an unconfirmed expectation. `address` is null for a
 * non-chat tab. Actions read this again when pressed.
 */
export function readChatTitleOwner(
  address: ChatOpenAddress | null,
  instanceId: string,
  tagOwner: string | undefined,
): ChatTitleOwner {
  const key = address === null ? null : keyOf(address);
  return {
    ownerUserId: chatTitleOwnerId(key, tagOwner),
    withheld: chatTitleWithheld(key, instanceId),
  };
}

/** The same verdict subscribed for a chat tab's rendered title. */
export function useChatTitleOwner(
  address: ChatOpenAddress | null,
  instanceId: string,
  tagOwner: string | undefined,
): ChatTitleOwner {
  const key = address === null ? null : keyOf(address);
  const ownerUserId = useSyncExternalStore(subscribeChatOpenExpectations, () =>
    chatTitleOwnerId(key, tagOwner),
  );
  const withheld = useSyncExternalStore(subscribeChatOpenExpectations, () =>
    chatTitleWithheld(key, instanceId),
  );
  return useMemo(() => ({ ownerUserId, withheld }), [ownerUserId, withheld]);
}

/** {@link useChatOpenExpectation} for an address that may be absent. */
export function useHeldChatOpenExpectation(
  address: ChatOpenAddress | null,
): ChatOpenExpectationEntry | null {
  const key = address === null ? null : keyOf(address);
  return useSyncExternalStore(subscribeChatOpenExpectations, () =>
    key === null ? null : (entries.get(key) ?? null),
  );
}

export function __resetChatOpenExpectationsForTests(): void {
  entries.clear();
  instancesUnder.clear();
  hiddenAdmissions.clear();
  __resetRetiredChatTileInstancesForTests();
  matchedUnder.clear();
  createdUnder.clear();
  ownerlessReferenceTiles.clear();
  nextToken = 0;
  notify();
}

/** A live tile’s substituted copy must keep the original owner’s identity. */
export const QualifiedPublishedCopyContext = createContext(false);
