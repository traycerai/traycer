import { useCallback, useSyncExternalStore } from "react";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  getNegotiatedStreamMethodVersions,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { useAppServingDecision } from "@/lib/host/app-serving-decision";
import {
  readNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { useOrganization, useOrganizationView } from "./organization-context";

/** At most this many tasks are opted into their orders by one request. */
const BOT_ORDER_TASKS_PER_REQUEST = 10;

/** The minor of `organization.read`, `.refresh` and `.subscribe` that serves orders. */
const BOT_ORDER_READ_VERSION = { major: 1, minor: 2 } as const;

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
 * The orders a view holds after a frame that answered `requested`.
 *
 * A frame with no `botOrders` says nothing about orders (History's frames,
 * an older computer, a pool read that failed), so what was held stays. A
 * frame that carries them answers every task it was asked for: a task it
 * lists is served as listed, and a task it leaves out is not served now, so
 * its order goes. Orders of tasks the frame was not asked for stay.
 */
export function mergeBotOrders(
  held: OrganizationView["botOrders"],
  answered: OrganizationView["botOrders"],
  requested: ReadonlyArray<string>,
): OrganizationView["botOrders"] {
  if (answered === undefined) return held;
  const asked = new Set(requested);
  return [
    ...(held ?? []).filter((order) => !asked.has(order.taskId)),
    ...answered.filter((order) => asked.has(order.taskId)),
  ];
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
  return (
    version.major === BOT_ORDER_READ_VERSION.major &&
    version.minor >= BOT_ORDER_READ_VERSION.minor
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

/**
 * The person's served Bots order of `taskId`, as rank keys; `null` while none
 * is served, which lists the task's bots as they were listed before orders.
 * An empty order is served, and lists them in the order they were added.
 *
 * Nothing is served, for any task, once the computer whose view this is is
 * known to refuse orders: the orders it served at 1.2 stay in its view, and
 * show again only if it serves them again. Not knowing what it supports
 * keeps them.
 */
export function useTaskBotOrder(taskId: string): ReadonlyArray<string> | null {
  const order = useOrganizationView(
    (view) => servedBotOrder(view, taskId),
    sameEntries,
  );
  return useOrganizationRefusesBotOrders() ? null : order;
}

/**
 * Whether the computer that answers the organization view (the view's own
 * peer, `organizationKeys.view`) is known to refuse Bots orders, read again
 * as the client moves and as handshakes are recorded.
 */
function useOrganizationRefusesBotOrders(): boolean {
  const client = useOrganization()?.client ?? null;
  const serving = useAppServingDecision("organization.read");
  const subscribe = useCallback(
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
  return useSyncExternalStore(subscribe, () => {
    const peerHostId = hostRpcServingTierHostId(
      "organization.read",
      client?.getActiveHostId() ?? null,
      readProcessHostRpcTierPlan(),
      null,
      serving,
      null,
    );
    return peerHostId !== null && peerBotOrderSupport(peerHostId) === "refuses";
  });
}

function servedBotOrder(
  view: OrganizationView | undefined,
  taskId: string,
): ReadonlyArray<string> | null {
  if (taskId === "") return null;
  return (
    view?.botOrders?.find((order) => order.taskId === taskId)?.entries ?? null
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
