import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryWorkItemKind,
  FactoryWorkLabel,
  HostWorkItemsListResponse,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

/**
 * `host.work.items.list`: the task's work items changed in the window, newest
 * first. Read from the ledger itself, so it answers while analytics lag.
 */
export function useWorkItemsListQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly windowDays: number;
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
  readonly limit: number;
  readonly enabled: boolean;
}): SingleHostQueryResult<HostWorkItemsListResponse> {
  const viewerId = useCloudChatViewerId();
  const { epicId, windowDays, kinds, labels, limit } = input;
  const params = useMemo(
    () => ({
      epicId,
      timezone: getViewerTimeZone(),
      windowDays,
      kinds: kinds === null ? null : [...kinds],
      labels: labels === null ? null : [...labels],
      limit,
      cursor: null,
      basis: "updated" as const,
      state: null,
      producerAgentId: null,
      search: null,
    }),
    [epicId, windowDays, kinds, labels, limit],
  );
  return useHostQuery<HostRpcRegistry, "host.work.items.list">({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: "host.work.items.list",
    params,
    options: { enabled: input.enabled, poll: false },
  });
}
