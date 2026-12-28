import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { CommGraphPairSource } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type {
  CommGraphCloudSubscriptionManager,
  CommGraphRowWatcher,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { ComposedGraph } from "@/lib/comm-graph/comm-graph-composition";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { createCommGraphPairReader } from "@/lib/comm-graph/comm-graph-pair-reader";
import { countRowsTo } from "@/lib/comm-graph/held-feed-merge";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";

/** What a pair's panel reads beside the graph; `null` without a picture. */
export function useCommGraphPairSource(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly cloudManager: CommGraphCloudSubscriptionManager;
  readonly epicId: string;
  readonly picture: ComposedGraph["picture"];
}): CommGraphPairSource | null {
  const { client, cloudManager, epicId, picture } = input;
  const own = picture?.range ?? null;
  const hasPerson = picture !== null && picture.person !== null;
  // An arm is a feed from its first frame on. One that starts again closes the
  // panel, so its key is enough.
  const feeds = JSON.stringify([
    hasPerson,
    ...(picture?.arms ?? []).flatMap(({ key, lifetime }) =>
      lifetime === null ? [] : [key],
    ),
  ]);
  const deletedBelow = useSyncExternalStore(
    (listener) => cloudManager.subscribe(listener),
    () => cloudManager.getPublishedGraph().deletedBelow,
    () => Number.NEGATIVE_INFINITY,
  );
  const read = useMemo(
    () =>
      hasPerson && client === null
        ? null
        : createCommGraphPairReader({
            epicId,
            client: hasPerson ? client : null,
            feeds: cloudManager,
          }),
    [client, cloudManager, epicId, hasPerson],
  );
  const watch = useCallback(
    (watcher: CommGraphRowWatcher) => cloudManager.watchRows(watcher),
    [cloudManager],
  );
  const isDeleted = useCallback(
    (row: CommGraphEvent) =>
      row.ingestVersion !== undefined &&
      row.ingestVersion < deletedBelow &&
      !isTeamRow(cloudManager.teamRows, row),
    [cloudManager, deletedBelow],
  );
  return useMemo(
    () => (own === null ? null : { feeds, own, read, watch, isDeleted }),
    [feeds, isDeleted, own, read, watch],
  );
}

/** A team counts its versions by itself, and none of its messages is deleted. */
function isTeamRow(
  arms: ReadonlyArray<ReadonlyArray<StretchRow>>,
  { eventId, timestamp }: CommGraphEvent,
): boolean {
  if (eventId === undefined) return false;
  const place = { capturedAt: timestamp, eventId };
  return arms.some(
    (rows) => rows[countRowsTo(rows, place, false)]?.eventId === eventId,
  );
}
