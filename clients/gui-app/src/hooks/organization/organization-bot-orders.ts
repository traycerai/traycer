import { useArrangementValue } from "@/lib/layout-overrides";
import { use, useCallback, useMemo, useSyncExternalStore } from "react";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { PersonalBotOrder } from "@traycer/protocol/host/organization/schemas";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  getNegotiatedStreamMethodVersions,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostServingDecision } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useAppServingDecision } from "@/lib/host/app-serving-decision";
import {
  readNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import {
  BotOrderEditsContext,
  heldBotOrder,
  newerBotOrderVersion,
  type BotOrderSave,
  type BotOrderShown,
} from "./organization-bot-order-edits";
import type { BotsOrdering } from "@/lib/bots-in-tasks/bots-ordering";
import {
  useBotsOrdering,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useRememberedBotOrder } from "@/stores/task-bots/bot-order-memory-store";
import { useOrganization, useOrganizationView } from "./organization-context";

/** At most this many tasks are opted into their orders by one request. */
const BOT_ORDER_TASKS_PER_REQUEST = 10;

/** The minor of `organization.read`, `.refresh` and `.subscribe` that serves orders. */
const BOT_ORDER_READ_VERSION = { major: 1, minor: 2 } as const;

/** The minor of `organization.command` that takes a Bots-order edit. */
const BOT_ORDER_COMMAND_VERSION = { major: 1, minor: 1 } as const;

/**
 * What the host and the pool both tell the person when a Bots-order save
 * lost to a change made elsewhere. The pool refuses the command with it; the
 * host records it as the failure of a command it had taken.
 */
export const BOT_ORDER_CONFLICT_MESSAGE =
  "Your bot order changed on another device; try again.";

/**
 * The requests that opt the open tasks `taskIds` into their Bots orders, of
 * at most {@link BOT_ORDER_TASKS_PER_REQUEST} tasks each, carried on from
 * `held`, the requests made so far. A request whose tasks are all still open
 * is the same array, so its subscription and the answer it holds are left
 * alone; a closed task changes only its own request; a newly open task joins
 * the latest request with room, or starts one. No request is ever empty, as
 * History's account-wide read is.
 */
export function nextBotOrderRequests(
  held: ReadonlyArray<string[]>,
  taskIds: ReadonlyArray<string>,
): string[][] {
  const open = new Set(taskIds);
  const placed = new Set<string>();
  const requests: string[][] = [];
  for (const request of held) {
    const kept = request.filter((taskId) => open.has(taskId));
    for (const taskId of kept) placed.add(taskId);
    if (kept.length === request.length) requests.push(request);
    else if (kept.length > 0) requests.push(kept);
  }
  for (const taskId of taskIds) {
    if (placed.has(taskId)) continue;
    const roomAt = requests.findLastIndex(
      (request) => request.length < BOT_ORDER_TASKS_PER_REQUEST,
    );
    if (roomAt === -1) requests.push([taskId]);
    else requests[roomAt] = [...requests[roomAt], taskId];
  }
  return requests;
}

/**
 * The orders a view holds after an answer about `requested`: a refresh, a
 * stream frame, or the last confirmed order a refused save puts back.
 *
 * An answer with no `botOrders` says nothing about orders (History's frames,
 * an older computer, a pool read that failed), so what was held stays. One
 * that carries them answers every task it was asked for: a task it leaves
 * out is not served now, so its order goes, and a task it lists is served as
 * listed, unless the view already holds a newer version of it. That answer
 * is older than what the computer has confirmed since, whichever way it came,
 * and the newer order stays. An answer at the same version replaces it: the
 * host shows a save it waits on at the version that save was sent at. Orders
 * of tasks the answer was not asked about stay.
 */
export function mergeBotOrders(
  held: OrganizationView["botOrders"],
  answered: OrganizationView["botOrders"],
  requested: ReadonlyArray<string>,
): OrganizationView["botOrders"] {
  if (answered === undefined) return held;
  const asked = new Set(requested);
  const before = new Map((held ?? []).map((order) => [order.taskId, order]));
  return [
    ...(held ?? []).filter((order) => !asked.has(order.taskId)),
    ...answered.flatMap((order) => {
      if (!asked.has(order.taskId)) return [];
      const newer = before.get(order.taskId);
      return newer !== undefined &&
        newerBotOrderVersion(newer.version, order.version)
        ? [newer]
        : [order];
    }),
  ];
}

/**
 * `held`, with each order `answered` serves at a newer version than the one
 * held for its task. Nothing is added and nothing removed: an answer older by
 * arrival than one already taken (`BotOrderAnswers`) can still say a newer
 * version exists, never that a task is or is not served.
 */
export function upgradedBotOrders(
  held: OrganizationView["botOrders"],
  answered: OrganizationView["botOrders"],
): OrganizationView["botOrders"] {
  if (held === undefined || answered === undefined) return held;
  return held.map(
    (order) =>
      answered.find(
        (candidate) =>
          candidate.taskId === order.taskId &&
          newerBotOrderVersion(candidate.version, order.version),
      ) ?? order,
  );
}

/**
 * Which answer to one Bots-order request is the latest, for one computer and
 * one person (`source`): a refresh answer counts only when no stream answer
 * carrying orders arrived after that refresh was sent. It outlives a stream
 * reopened on the same computer; another computer or person starts it over.
 */
export interface BotOrderAnswers {
  /** A refresh leaves now. */
  readonly refreshSent: (source: string) => void;
  /** A stream answer arrived; one with no `botOrders` says nothing of them. */
  readonly streamed: (
    source: string,
    orders: OrganizationView["botOrders"],
  ) => void;
  /** Whether the last refresh sent is newer than every stream answer. */
  readonly refreshIsLatest: (source: string) => boolean;
  /** The orders of the last stream answer, `undefined` before any. */
  readonly lastStreamed: (source: string) => OrganizationView["botOrders"];
}

export function createBotOrderAnswers(): BotOrderAnswers {
  let current: string | null = null;
  let streamedOrders: OrganizationView["botOrders"] = undefined;
  let streamAnswers = 0;
  // How many stream answers had arrived when the last refresh left.
  let refreshSentAfter: number | null = null;
  const from = (source: string): void => {
    if (current === source) return;
    current = source;
    streamedOrders = undefined;
    streamAnswers = 0;
    refreshSentAfter = null;
  };
  return {
    refreshSent: (source) => {
      from(source);
      refreshSentAfter = streamAnswers;
    },
    streamed: (source, orders) => {
      from(source);
      if (orders === undefined) return;
      streamedOrders = orders;
      streamAnswers += 1;
    },
    refreshIsLatest: (source) => {
      from(source);
      return refreshSentAfter === streamAnswers;
    },
    lastStreamed: (source) => {
      from(source);
      return streamedOrders;
    },
  };
}

/**
 * What a computer's handshakes say about Bots orders, which need
 * `organization.read`, `.refresh` and `.subscribe` at 1.2 or later: it
 * `serves` them when all three are known to meet that, `refuses` them when
 * any is known not to (absent, or older), and is `unknown` otherwise.
 */
export type BotOrderSupport = "serves" | "refuses" | "unknown";

export function botOrderSupport(versions: {
  readonly read: NegotiatedMethodVersion;
  readonly refresh: NegotiatedMethodVersion;
  readonly subscribe: NegotiatedMethodVersion;
}): BotOrderSupport {
  const all = [versions.read, versions.refresh, versions.subscribe];
  if (
    all.some(
      (version) =>
        version === false ||
        (version !== null && !meetsBotOrderVersion(version)),
    )
  )
    return "refuses";
  return all.every((version) => version !== null) ? "serves" : "unknown";
}

function meetsBotOrderVersion(version: SchemaVersion): boolean {
  return meetsVersion(version, BOT_ORDER_READ_VERSION);
}

function meetsVersion(
  version: SchemaVersion,
  floor: { readonly major: number; readonly minor: number },
): boolean {
  return version.major === floor.major && version.minor >= floor.minor;
}

/**
 * Whether `peerHostId` is known to take a Bots-order edit: it negotiated
 * `organization.command` at 1.1 or later. Apart from reading orders, which
 * needs other methods at 1.2.
 */
function peerTakesBotOrderEdits(peerHostId: string): boolean {
  const version = readNegotiatedMethodVersion(
    peerHostId,
    "organization.command",
  );
  return (
    version !== null &&
    version !== false &&
    meetsVersion(version, BOT_ORDER_COMMAND_VERSION)
  );
}

/** {@link botOrderSupport} of `peerHostId`, as its handshakes are recorded. */
function peerBotOrderSupport(peerHostId: string): BotOrderSupport {
  // A recorded stream handshake that lists no subscribe cannot serve one.
  const streams = getNegotiatedStreamMethodVersions(peerHostId);
  return botOrderSupport({
    read: readNegotiatedMethodVersion(peerHostId, "organization.read"),
    refresh: readNegotiatedMethodVersion(peerHostId, "organization.refresh"),
    subscribe:
      streams === null
        ? null
        : (streams.get("organization.subscribe") ?? false),
  });
}

/**
 * Whether the computer that serves the person's organization (`peerHostId`,
 * the routed subscription's peer) is known to serve Bots orders, as its
 * handshakes are recorded; `false` with no peer.
 */
export function useServesBotOrders(peerHostId: string | null): boolean {
  return useSyncExternalStore(
    subscribeNegotiatedVersions,
    () => peerHostId !== null && peerBotOrderSupport(peerHostId) === "serves",
  );
}

/** Hears every handshake recorded, unary and stream alike. */
function subscribeNegotiatedVersions(listener: () => void): () => void {
  const stopUnary = subscribeNegotiatedManifests(listener);
  const stopStream = subscribeNegotiatedStreamVersions(() => {
    listener();
  });
  return () => {
    stopUnary();
    stopStream();
  };
}

/** Whether a view's pending or failed item is a task's Bots-order edit. */
export function isBotOrderScope(scope: string): boolean {
  return scope.startsWith("botOrder:");
}

/** The scope of a pending or failed edit of `taskId`'s Bots order. */
function botOrderScope(taskId: string): string {
  return `botOrder:${taskId}`;
}

/**
 * An answer to the order request of `taskIds`, as it may be taken.
 *
 * `projected` are the tasks the answer itself shows a save waiting on: what
 * it serves of them is that save, not a confirmed order. A task whose waiting
 * save is one the host reported failed (`failed`) is left out of `orders` and
 * `taskIds`, so the order the view holds for it stays.
 */
export function botOrderAnswer(
  view: OrganizationView,
  taskIds: ReadonlyArray<string>,
  failed: (commandId: string) => boolean,
): {
  readonly orders: OrganizationView["botOrders"];
  readonly taskIds: ReadonlyArray<string>;
  readonly projected: ReadonlyArray<string>;
} {
  const waitingOn = (taskId: string): ReadonlyArray<string> =>
    view.pending
      .filter((item) => item.scope === botOrderScope(taskId))
      .flatMap((item) => item.commandIds);
  const projected = taskIds.filter((taskId) => waitingOn(taskId).length > 0);
  const stale = new Set(
    projected.filter((taskId) => waitingOn(taskId).some(failed)),
  );
  return {
    orders: view.botOrders?.filter((order) => !stale.has(order.taskId)),
    taskIds: taskIds.filter((taskId) => !stale.has(taskId)),
    projected,
  };
}

type PendingStatus = OrganizationView["pending"][number]["status"];

/**
 * How the computer's save of the person's last Bots-order edit of `taskId`
 * stands, `null` while none waits.
 */
export function useTaskBotOrderPending(taskId: string): PendingStatus | null {
  return useOrganizationView(
    (view) =>
      view?.pending.find((item) => item.scope === botOrderScope(taskId))
        ?.status ?? null,
    Object.is,
  );
}

/**
 * The person's Bots order of `taskId`, as rank keys: the one served, and until
 * then the one this device was last served. `null` with neither, which lists
 * the task's bots as they were listed before orders. An empty order is served,
 * and lists them in the order they were added.
 *
 * Nothing is served, for any task, once the computer whose view this is is
 * known to refuse orders: the orders it served at 1.2 stay in its view, and
 * show again only if it serves them again. Not knowing what it supports
 * keeps them.
 *
 * While a save of the person's own reorder is out, a served task shows the
 * order the drop left (`useHeldBotOrder`).
 */
export function useTaskBotOrder(taskId: string): ReadonlyArray<string> | null {
  const order = useOrganizationView(
    (view) => servedBotOrder(view, taskId)?.entries ?? null,
    sameEntries,
  );
  const held = useHeldBotOrder(taskId);
  const remembered = useRememberedBotOrder(taskId);
  const refuses = useOrganizationRefusesBotOrders();
  if (refuses) return null;
  return order === null ? remembered : (held ?? order);
}

const subscribeToNothing = (): (() => void) => () => undefined;

/**
 * The order a drop left for `taskId` (`heldBotOrder`), `null` when none is
 * held. Drawn in the served order's place while its save is out, so the
 * dropped bot stays where it was dropped; then the host's view shows the save
 * waiting, or the pool's answer is read (see `BotOrderEdits`).
 */
function useHeldBotOrder(taskId: string): ReadonlyArray<string> | null {
  const edits = use(BotOrderEditsContext)?.edits ?? null;
  return useSyncExternalStore(edits?.subscribe ?? subscribeToNothing, () =>
    edits === null ? null : heldBotOrder(edits.getSnapshot(), taskId),
  );
}

/**
 * The person's Bots order of a task they may reorder now, as they were shown
 * it, and the one way to save a new one.
 */
export interface TaskBotOrderEdit {
  readonly version: string;
  readonly entries: ReadonlyArray<string>;
  /**
   * Sends the task's whole new order (`entries`) at the version of `shown`,
   * the order the person was shown when the drag began; the save, or `null`
   * while one is sending. `sorted` says the list was drawn in a sort.
   */
  readonly save: (
    shown: BotOrderShown,
    entries: ReadonlyArray<string>,
    sorted: boolean,
  ) => BotOrderSave | null;
}

/**
 * How `taskId`'s Bots list is ordered now: Custom while a drop on its sorted
 * list shows, then the task's own choice, then the layout default.
 */
export function useTaskBotsOrdering(taskId: string): BotsOrdering {
  const chosen = useBotsOrdering(taskId);
  const defaultOrdering = useArrangementValue("botsOrdering");
  const edits = use(BotOrderEditsContext)?.edits ?? null;
  const custom = useSyncExternalStore(
    edits?.subscribe ?? subscribeToNothing,
    () => edits?.getSnapshot().custom.has(taskId) === true,
  );
  if (custom) return null;
  return chosen === undefined ? defaultOrdering : chosen;
}

/**
 * Orders `taskId`'s Bots list as the person chooses, over a drop on its
 * sorted list that is still being saved.
 */
export function useChooseTaskBotsOrdering(
  taskId: string,
): (ordering: BotsOrdering) => void {
  const edits = use(BotOrderEditsContext)?.edits ?? null;
  return useCallback(
    (ordering) => {
      edits?.ordered(taskId);
      useLeftPanelStore.getState().setBotsOrdering(taskId, ordering);
    },
    [edits, taskId],
  );
}

/**
 * Whether the person may reorder `taskId`'s bots now, and how; `null` while
 * they may not:
 * - no order of the task is served, or the last answer to its order request
 *   carried no orders (the order shown may be out of date), or showed a save
 *   of the task waiting;
 * - the computer that serves the organization is not known to serve orders,
 *   or the one that takes its edits is not known to take this one;
 * - an edit of the order is out: the person's own save from this window,
 *   which nothing of the computer's may show yet, or one the computer
 *   still has waiting (`botOrder:<task>`), from this window or another.
 */
export function useTaskBotOrderEdit(taskId: string): TaskBotOrderEdit | null {
  const organization = useOrganization();
  const value = use(BotOrderEditsContext);
  const served = useOrganizationView(
    (view) => servedBotOrder(view, taskId),
    sameServedOrder,
  );
  const pending = useTaskBotOrderPending(taskId) !== null;
  const edits = value?.edits ?? null;
  const editing = useSyncExternalStore(
    edits?.subscribe ?? subscribeToNothing,
    () => {
      const snapshot = edits?.getSnapshot();
      return (
        snapshot === undefined ||
        snapshot.saves.has(taskId) ||
        snapshot.unconfirmed.has(taskId) ||
        snapshot.projected.has(taskId)
      );
    },
  );
  const takesEdits = useOrganizationTakesBotOrderEdits();
  const save = value?.save ?? null;
  return useMemo(() => {
    if (
      served === null ||
      save === null ||
      organization?.supported !== true ||
      pending ||
      editing ||
      !takesEdits
    )
      return null;
    return {
      version: served.version,
      entries: served.entries,
      save: (shown, entries, sorted) => save(taskId, shown, entries, sorted),
    };
  }, [
    editing,
    organization?.supported,
    pending,
    save,
    served,
    takesEdits,
    taskId,
  ]);
}

/**
 * Whether the computer that answers the organization view (the view's own
 * peer, `organizationKeys.view`) is known to refuse Bots orders, read again
 * as the client moves and as handshakes are recorded.
 */
function useOrganizationRefusesBotOrders(): boolean {
  const client = useOrganization()?.client ?? null;
  const serving = useAppServingDecision("organization.read");
  const subscribe = useClientAndVersionsSubscription(client);
  return useSyncExternalStore(subscribe, () => {
    const peerHostId = organizationPeerHostId(
      "organization.read",
      client,
      serving,
    );
    return peerHostId !== null && peerBotOrderSupport(peerHostId) === "refuses";
  });
}

/**
 * Whether the person's Bots-order edits can be sent: the computer that
 * answers the organization view is known to serve orders, and the one that
 * takes organization edits, routed on its own, is known to take this edit.
 * Unknown is no.
 */
function useOrganizationTakesBotOrderEdits(): boolean {
  const client = useOrganization()?.client ?? null;
  const readServing = useAppServingDecision("organization.read");
  const commandServing = useAppServingDecision("organization.command");
  const subscribe = useClientAndVersionsSubscription(client);
  return useSyncExternalStore(subscribe, () => {
    const readPeer = organizationPeerHostId(
      "organization.read",
      client,
      readServing,
    );
    const commandPeer = organizationPeerHostId(
      "organization.command",
      client,
      commandServing,
    );
    return (
      readPeer !== null &&
      peerBotOrderSupport(readPeer) === "serves" &&
      commandPeer !== null &&
      peerTakesBotOrderEdits(commandPeer)
    );
  });
}

/** Hears handshakes recorded and the client moving to another computer. */
function useClientAndVersionsSubscription(
  client: HostClient<HostRpcRegistry> | null,
): (listener: () => void) => () => void {
  return useCallback(
    (listener: () => void): (() => void) => {
      const stopVersions = subscribeNegotiatedVersions(listener);
      const stopClient = client?.onChange(listener) ?? null;
      return () => {
        stopVersions();
        stopClient?.();
      };
    },
    [client],
  );
}

/** The computer that answers `method` of the organization family now. */
function organizationPeerHostId(
  method: "organization.read" | "organization.command",
  client: HostClient<HostRpcRegistry> | null,
  serving: HostServingDecision,
): string | null {
  return hostRpcServingTierHostId(
    method,
    client?.getActiveHostId() ?? null,
    readProcessHostRpcTierPlan(),
    null,
    serving,
    null,
  );
}

function servedBotOrder(
  view: OrganizationView | undefined,
  taskId: string,
): PersonalBotOrder | null {
  if (taskId === "") return null;
  return view?.botOrders?.find((order) => order.taskId === taskId) ?? null;
}

function sameServedOrder(
  left: PersonalBotOrder | null,
  right: PersonalBotOrder | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.version === right.version && sameEntries(left.entries, right.entries)
  );
}

function sameEntries(
  left: ReadonlyArray<string> | null,
  right: ReadonlyArray<string> | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.length === right.length &&
    left.every((entry, index) => entry === right[index])
  );
}
