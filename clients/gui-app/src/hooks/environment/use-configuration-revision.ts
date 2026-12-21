import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  useEnvironmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import {
  REVISION_MOVED_READS,
  confirmInitialConfiguration,
  invalidateConfigurationReads,
} from "./environment-host-list-key";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";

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
    method: "environment.configuration.revision",
    params: { environmentId: environmentId ?? "" },
    cacheKeyIdentity: [],
    mapResponse: (response) => response,
    enabled: environmentId !== null,
    poll: true,
  });
  const position = revision.data?.revision ?? null;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (environmentId === null || position === null) return;
    const current = JSON.stringify([viewerId, environmentId, position]);
    if (seen.current === current) return;
    const first = seen.current === null;
    seen.current = current;
    // The first position closes a read that raced this mount’s first item read.
    if (first) {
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
    } else {
      invalidateConfigurationReads(
        queries,
        environmentId,
        REVISION_MOVED_READS,
      );
    }
    // Each override's `effectiveEnvOs` follows the environment's rows.
    void queries.invalidateQueries({
      queryKey: hostOverrideQueryKeys.summaries(environmentId),
    });
  }, [environmentId, kind, position, queries, viewerId]);
}
