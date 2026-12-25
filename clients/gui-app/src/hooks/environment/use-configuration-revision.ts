import { useCallback, useEffect, useRef } from "react";
import {
  CancelledError,
  queryOptions,
  useQueryClient,
} from "@tanstack/react-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  environmentCloudQuery,
  useEnvironmentCloudOperation,
  useEnvironmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import { confirmInitialConfiguration } from "./environment-host-list-key";
import {
  beginRound,
  noteCheckedRevision,
} from "@/lib/environment/revision-reads";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import {
  firstReadsUnderWay,
  rereadAtRevision,
  rereadUnchecked,
  retryReadsBehindRevision,
} from "./revision-rereads";

const METHOD = "environment.configuration.revision";

/**
 * One authoritative apply position for the configuration, including one with
 * zero hosts, read by the app itself from authn. Never infer it from a chosen
 * host, max(item.revision), or an empty inventory: delivery can lag, and
 * deleting the newest/final item must still move this position. Receipt and
 * room state have independent readers.
 */
export function useConfigurationRevision(
  environmentId: string | null,
  kind: "personal" | "team",
): void {
  const viewerId = useCloudChatViewerId();
  const queries = useQueryClient();
  const revision = useEnvironmentCloudQuery({
    method: METHOD,
    params: { environmentId: environmentId ?? "" },
    cacheKeyIdentity: [],
    mapResponse: (response) => response,
    enabled: environmentId !== null,
    poll: true,
  });
  const position = revision.data?.revision ?? null;
  // Every answer counts, the ones that name the same position too: a read that
  // failed after the position moved is asked again on the next.
  const checkedAt = revision.dataUpdatedAt;
  const seen = useRef<{
    readonly reader: string;
    readonly position: string;
    readonly moved: boolean;
  } | null>(null);
  useEffect(() => {
    if (environmentId === null || position === null) return;
    const checked = BigInt(position);
    const reader = JSON.stringify([viewerId, environmentId]);
    const last = seen.current?.reader === reader ? seen.current : null;
    if (last?.position === position) {
      if (last.moved) retryReadsBehindRevision(queries, environmentId, checked);
      return;
    }
    seen.current = { reader, position, moved: last !== null };
    if (last !== null) {
      rereadAtRevision(queries, environmentId, checked);
      return;
    }
    // The first position closes a read that raced this mount’s first item read.
    noteCheckedRevision(queries, environmentId, checked);
    if (!firstReadsUnderWay(queries, environmentId))
      beginRound(queries, environmentId, checked);
    confirmInitialConfiguration(queries, environmentId);
    // Recheck the cached role on team entry without refetching the raw directory.
    if (kind === "team") {
      void queries.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(
          ENVIRONMENT_CLOUD_QUERY_SCOPE,
          "environment.list",
        ),
      });
    }
    void queries.invalidateQueries({
      queryKey: hostOverrideQueryKeys.summaries(environmentId),
    });
  }, [checkedAt, environmentId, kind, position, queries, viewerId]);
}

/**
 * Asks the environment's position now, whether or not a page is polling it, and
 * re-reads what moved. A check that fails re-reads everything it stands for;
 * one that a later check replaced leaves that to it.
 */
export function useConfigurationRevisionCheck(): (
  environmentId: string,
) => void {
  const viewerId = useCloudChatViewerId();
  const queries = useQueryClient();
  const begin = useEnvironmentCloudOperation();
  return useCallback(
    (environmentId) => {
      const params = { environmentId };
      const read = environmentCloudQuery(METHOD, params, viewerId, []);
      const check = async (): Promise<void> => {
        // A poll already out may have been answered before the change.
        await queries.cancelQueries({ queryKey: read.queryKey, exact: true });
        const { revision } = await queries.fetchQuery(
          queryOptions({
            ...read,
            queryFn: () => begin()(METHOD, params),
            staleTime: 0,
          }),
        );
        rereadAtRevision(queries, environmentId, BigInt(revision));
      };
      void check().catch((error: unknown) => {
        if (error instanceof CancelledError) return;
        rereadUnchecked(queries, environmentId);
      });
    },
    [begin, queries, viewerId],
  );
}
