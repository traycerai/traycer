/**
 * The live tail of a team environment's graph feed: what comes in after a place
 * in it. Whoever holds the feed opens it there, and applies the frames.
 */
import type { z } from "zod";
import {
  isReopenableHostStreamClose,
  TEAM_MEMBER_REMOVED_FATAL_CODE,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { environmentCommunicationGraphSubscribeServerFrameSchema } from "@traycer/protocol/host/environment/arm-streams";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { EnvironmentFeed } from "@/lib/comm-graph/held-stretch-page";
import {
  createEnvironmentArmStream,
  type EnvironmentArmFrame,
  type EnvironmentArmStream,
} from "@/lib/environment-arm/environment-arm-stream";
import {
  environmentGraphGrant,
  refuseEnvironmentGraph,
} from "@/lib/environment-arm/environment-graph-access";

export type EnvironmentGraphFrame = Extract<
  z.infer<typeof environmentCommunicationGraphSubscribeServerFrameSchema>,
  { readonly kind: "events" }
>;

export interface EnvironmentGraphTailPorts {
  readonly poolHostId: string;
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly feed: EnvironmentFeed;
  /**
   * The place to go on from, asked at every (re)subscribe. `null` for a feed
   * that had no message when it was read.
   */
  readonly readSinceCursor: () => HostCommunicationGraphCloudFeedCursor | null;
  /** What is known of the feed goes up to here, which can be past that place. */
  readonly appliedThrough: () => HostCommunicationGraphCloudFeedCursor | null;
  readonly onFrame: (frame: EnvironmentGraphFrame) => void;
  /** The feed there is now is another one, and what is held is not of it. */
  readonly onReplaced: () => void;
  /** Nothing comes in for now. `isHeld` where nothing was missed. */
  readonly onInterrupted: (isHeld: boolean) => void;
  readonly onConnected?: () => void;
  /**
   * No other stream follows. A refusal is not told here, but to all that watch
   * the feed (`watchEnvironmentGraph`).
   */
  readonly onFailed: () => void;
}

/** An empty cursor asks for the whole feed, which this never does. */
const FEED_START: HostCommunicationGraphCloudFeedCursor = {
  ingestVersion: 0,
  eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
};

/** Closed until it is told to open. */
export function createEnvironmentGraphTail(
  ports: EnvironmentGraphTailPorts,
): EnvironmentArmStream {
  const { client, feed } = ports;
  let grant: object | null = null;
  return createEnvironmentArmStream({
    poolHostId: ports.poolHostId,
    open: () => {
      grant = environmentGraphGrant(feed);
      return client.subscribeWithParamsProvider(
        "environment.communicationGraph.subscribe",
        () => ({
          ...feed,
          sinceCursor: ports.readSinceCursor() ?? FEED_START,
        }),
      );
    },
    parse: parseEnvironmentGraphFrame,
    endOf: environmentGraphEndOf,
    onFrame: (frame) => {
      const applied = ports.appliedThrough();
      if (applied !== null && frame.headVersion < applied.ingestVersion) {
        ports.onReplaced();
      } else {
        ports.onFrame(frame);
      }
    },
    onInterrupted: ports.onInterrupted,
    onConnected: ports.onConnected,
    onEnded: (end) => {
      if (end === "refused") refuseEnvironmentGraph(feed, grant);
      else ports.onFailed();
    },
  });
}

export function parseEnvironmentGraphFrame(
  envelope: StreamFrameEnvelope,
): EnvironmentArmFrame<EnvironmentGraphFrame> | null {
  const parsed =
    environmentCommunicationGraphSubscribeServerFrameSchema.safeParse(envelope);
  if (!parsed.success) return null;
  const frame = parsed.data;
  return frame.kind === "pong"
    ? { kind: "pong" }
    : { kind: "frame", generation: frame.generation, frame };
}

/** With a door reason it is the pool that refuses the app, not the person. */
export function isEnvironmentGraphRefused(
  reason: StreamCloseReason | null,
): boolean {
  if (reason?.kind !== "fatalError") return false;
  const { code, doorReason } = reason.details;
  return (
    code === TEAM_MEMBER_REMOVED_FATAL_CODE ||
    (code === "FORBIDDEN" && doorReason === undefined)
  );
}

function environmentGraphEndOf(
  reason: StreamCloseReason | null,
): "refused" | "failed" | null {
  if (isEnvironmentGraphRefused(reason)) return "refused";
  return isReopenableHostStreamClose(reason) ? null : "failed";
}
