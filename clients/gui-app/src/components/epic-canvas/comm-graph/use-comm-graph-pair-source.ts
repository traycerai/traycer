import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { CommGraphPairSource } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type {
  CommGraphCloudSubscriptionManager,
  CommGraphRowWatcher,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { ComposedGraph } from "@/lib/comm-graph/comm-graph-composition";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { createCommGraphPairReader } from "@/lib/comm-graph/comm-graph-pair-reader";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";

/** What a pair's panel reads beside the graph; `null` without a picture. */
export function useCommGraphPairSource(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly cloudManager: CommGraphCloudSubscriptionManager;
  readonly epicId: string;
  readonly picture: ComposedGraph["picture"];
}): CommGraphPairSource | null {
  const { client, cloudManager, epicId, picture } = input;
  const binding = useHostBinding();
  const pool = useMemo(
    () =>
      binding === null ? null : resolveNamedHostClient(binding, POOL_HOST_ID),
    [binding],
  );
  const own = picture?.range ?? null;
  const hasPerson = picture !== null && picture.person !== null;
  // An arm is a feed from its first frame on. One that starts again closes the
  // panel, so which environment it is of is enough.
  const environmentIds = (picture?.arms ?? [])
    .flatMap(({ environmentId, lifetime }) =>
      lifetime === null ? [] : [environmentId],
    )
    .join(ID);
  const feeds = useMemo(
    (): ReadonlyArray<string | null> => [
      ...(hasPerson ? [null] : []),
      ...(environmentIds === "" ? [] : environmentIds.split(ID)),
    ],
    [environmentIds, hasPerson],
  );
  const deletedBelow = useSyncExternalStore(
    (listener) => cloudManager.subscribe(listener),
    () => cloudManager.getPublishedGraph().deletedBelow,
    () => Number.NEGATIVE_INFINITY,
  );
  const canRead = !hasPerson || client !== null;
  const read = useMemo(
    () =>
      canRead
        ? createCommGraphPairReader({
            epicId,
            client,
            pool,
            graph: cloudManager,
          })
        : null,
    [canRead, client, cloudManager, epicId, pool],
  );
  const watch = useCallback(
    (watcher: CommGraphRowWatcher) => cloudManager.watchRows(watcher),
    [cloudManager],
  );
  const isDeleted = useCallback(
    // A team counts its versions by itself, and none of its messages is deleted.
    ({ environmentId, ingestVersion }: CommGraphEvent) =>
      environmentId === null &&
      ingestVersion !== undefined &&
      ingestVersion < deletedBelow,
    [deletedBelow],
  );
  return useMemo(
    () => (own === null ? null : { feeds, own, read, watch, isDeleted }),
    [feeds, isDeleted, own, read, watch],
  );
}

const ID = "\u0000";
