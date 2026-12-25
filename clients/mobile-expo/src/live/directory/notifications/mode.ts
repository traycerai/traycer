import {
  NOTIFICATIONS_PARTITIONED_CLEAR_ALL_MINOR,
  NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR,
  NOTIFICATIONS_PARTITIONED_LIST_MAJOR,
  NOTIFICATIONS_PARTITIONED_LIST_MINOR,
  NOTIFICATIONS_PARTITIONED_MARK_ALL_READ_MINOR,
  servesCloudNotificationPartition,
} from "@/lib/notifications/notification-feed-mode";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ComputerClient } from "../../../client";
import type { Remote } from "../rpc";

const HOST_FEED = "host.notifications.feed.subscribe";
export const CLOUD_FEED = "host.notifications.cloudFeed.subscribe";

/** The versions that understand `home: "local"`. An older computer drops it. */
export const PARTITIONED = {
  "host.notifications.list": {
    major: NOTIFICATIONS_PARTITIONED_LIST_MAJOR,
    minor: NOTIFICATIONS_PARTITIONED_LIST_MINOR,
  },
  "host.notifications.markAllRead": {
    major: 1,
    minor: NOTIFICATIONS_PARTITIONED_MARK_ALL_READ_MINOR,
  },
  "host.notifications.clearAll": {
    major: 1,
    minor: NOTIFICATIONS_PARTITIONED_CLEAR_ALL_MINOR,
  },
  "host.notifications.indicatorState": {
    major: 1,
    minor: NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR,
  },
} satisfies Record<string, SchemaVersion>;

/**
 * `local`: this computer's own complete feed. `cloud`: the account's feed, with
 * only this computer's local rows beside it.
 */
export type FeedMode = "local" | "cloud";

function meets(version: SchemaVersion | null, floor: SchemaVersion): boolean {
  return (
    version !== null &&
    version.major === floor.major &&
    version.minor >= floor.minor
  );
}

function answerOf(
  remote: Remote,
  method: typeof HOST_FEED | typeof CLOUD_FEED,
  refused: string | null,
  serves: (version: SchemaVersion) => boolean,
): "pass" | "fail" | "unanswered" {
  const client = remote.streamClient;
  if (client.getMethodSupport(method) === "unsupported") return "fail";
  const version = client.getMethodSchemaVersion(method);
  if (version === null)
    return refused === client.instanceId ? "fail" : "unanswered";
  return serves(version) ? "pass" : "fail";
}

/**
 * The reference's `useNotificationFeedModeFor`. Null while a stream still owes
 * an answer, when the mode already held stands. A `saved` copy of the
 * account's feed answers for it until it does.
 */
export function negotiatedMode(
  remote: Remote,
  cloud: Remote,
  saved: boolean,
): FeedMode | null {
  for (const [method, floor] of Object.entries(PARTITIONED))
    if (!meets(getNegotiatedHostMethodVersion(remote.hostId, method), floor))
      return "local";
  const account = answerOf(
    cloud,
    CLOUD_FEED,
    useCloudNotificationsStore.getState().refusedFeedClientId,
    servesCloudNotificationPartition,
  );
  const answers = [
    account === "unanswered" && saved ? "pass" : account,
    answerOf(
      remote,
      HOST_FEED,
      useHostNotificationsStore.getState().refusedFeedClientId,
      (version) => meets(version, { major: 1, minor: 2 }),
    ),
  ];
  if (answers.includes("fail")) return "local";
  return answers.includes("unanswered") ? null : "cloud";
}

/**
 * Who serves the account's feed: this computer when it can, else Traycer cloud.
 */
export function cloudPeer(computer: ComputerClient, remote: Remote): Remote {
  const serves = answerOf(
    remote,
    CLOUD_FEED,
    null,
    servesCloudNotificationPartition,
  );
  return serves === "fail" ? (computer.pool() ?? remote) : remote;
}
