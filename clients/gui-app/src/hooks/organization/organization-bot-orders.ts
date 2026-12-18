import { useSyncExternalStore } from "react";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  getNegotiatedStreamMethodVersion,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  readNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { useOrganizationView } from "./organization-context";

/** At most this many tasks are opted into their orders by one request. */
const BOT_ORDER_TASKS_PER_REQUEST = 10;

/** The minor of `organization.read`, `.refresh` and `.subscribe` that serves orders. */
const BOT_ORDER_READ_VERSION = { major: 1, minor: 2 } as const;

/**
 * The open tasks opted into their Bots orders, in requests of
 * {@link BOT_ORDER_TASKS_PER_REQUEST}; none for no task, so no request ever
 * carries an empty task list, which is History's account-wide read.
 */
export function botOrderRequests(taskIds: ReadonlyArray<string>): string[][] {
  const requests: string[][] = [];
  for (let i = 0; i < taskIds.length; i += BOT_ORDER_TASKS_PER_REQUEST)
    requests.push(taskIds.slice(i, i + BOT_ORDER_TASKS_PER_REQUEST));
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
 * Whether a computer serves Bots orders: it negotiated `organization.read`,
 * `.refresh` and `.subscribe` at 1.2 or later. Nothing known reads as no.
 */
export function servesBotOrders(versions: {
  readonly read: NegotiatedMethodVersion;
  readonly refresh: NegotiatedMethodVersion;
  readonly subscribe: SchemaVersion | null;
}): boolean {
  return (
    meetsBotOrderVersion(versions.read) &&
    meetsBotOrderVersion(versions.refresh) &&
    meetsBotOrderVersion(versions.subscribe)
  );
}

function meetsBotOrderVersion(version: NegotiatedMethodVersion): boolean {
  return (
    version !== null &&
    version !== false &&
    version.major === BOT_ORDER_READ_VERSION.major &&
    version.minor >= BOT_ORDER_READ_VERSION.minor
  );
}

/**
 * {@link servesBotOrders} for the computer that serves the person's
 * organization (`peerHostId`, the routed subscription's peer), as its
 * handshakes are recorded; `false` with no peer.
 */
export function useServesBotOrders(peerHostId: string | null): boolean {
  return useSyncExternalStore(
    subscribeNegotiatedVersions,
    () =>
      peerHostId !== null &&
      servesBotOrders({
        read: readNegotiatedMethodVersion(peerHostId, "organization.read"),
        refresh: readNegotiatedMethodVersion(
          peerHostId,
          "organization.refresh",
        ),
        subscribe: getNegotiatedStreamMethodVersion(
          peerHostId,
          "organization.subscribe",
        ),
      }),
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

/** The scope of a task's waiting or failed Bots-order edit in a view. */
export function botOrderScope(taskId: string): string {
  return `botOrder:${taskId}`;
}

export function isBotOrderScope(scope: string): boolean {
  return scope.startsWith("botOrder:");
}

/**
 * The person's served Bots order of `taskId`, as rank keys; `null` while none
 * is served, which lists the task's bots as they were listed before orders.
 * An empty order is served, and lists them in the order they were added.
 */
export function useTaskBotOrder(taskId: string): ReadonlyArray<string> | null {
  return useOrganizationView(
    (view) => servedBotOrder(view, taskId),
    sameEntries,
  );
}

/** Whether an edit of the person's Bots order of `taskId` is still waiting. */
export function useTaskBotOrderPending(taskId: string): boolean {
  return useOrganizationView(
    (view) =>
      view?.pending.some((item) => item.scope === botOrderScope(taskId)) ===
      true,
    Object.is,
  );
}

function servedBotOrder(
  view: OrganizationView | undefined,
  taskId: string,
): ReadonlyArray<string> | null {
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
