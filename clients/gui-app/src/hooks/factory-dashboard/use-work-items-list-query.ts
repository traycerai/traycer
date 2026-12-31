import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryWorkItemKind,
  FactoryWorkItemState,
  FactoryWorkLabel,
  HostWorkItemsListResponseV20,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

const METHOD = "host.work.items.list";

/**
 * Whether the host lists by delivery and by state, and counts what it lists.
 * An older one lists by last update alone.
 */
export function useWorkItemsCounted(hostId: string): boolean {
  const version = useHostMethodSchemaVersion(hostId, METHOD);
  return version !== null && version.major >= 2;
}

/**
 * `host.work.items.list`: the task's work items of the window, newest first.
 * Read from the ledger itself, so it answers while analytics lag. A host that
 * cannot list by delivery is asked for the items it changed; one that cannot
 * filter by state is not asked, since it would answer every item.
 */
export function useWorkItemsListQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly windowDays: number;
  readonly basis: "delivered" | "updated";
  readonly state: FactoryWorkItemState | null;
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
  readonly limit: number;
  readonly enabled: boolean;
}): SingleHostQueryResult<HostWorkItemsListResponseV20> {
  const viewerId = useCloudChatViewerId();
  const counted = useWorkItemsCounted(input.hostId);
  const { epicId, windowDays, state, kinds, labels, limit } = input;
  const basis = counted ? input.basis : "updated";
  const params = useMemo(
    () => ({
      epicId,
      timezone: getViewerTimeZone(),
      windowDays,
      kinds: kinds === null ? null : [...kinds],
      labels: labels === null ? null : [...labels],
      limit,
      cursor: null,
      basis,
      state,
      producerAgentId: null,
      search: null,
    }),
    [epicId, windowDays, basis, state, kinds, labels, limit],
  );
  return useHostQuery<HostRpcRegistry, "host.work.items.list">({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: METHOD,
    params,
    options: {
      enabled: input.enabled && (counted || state === null),
      poll: false,
    },
  });
}
