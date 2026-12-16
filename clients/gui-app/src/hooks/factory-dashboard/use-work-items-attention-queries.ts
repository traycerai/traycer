import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryWorkLabel,
  HostWorkItemsAttentionResponse,
  WorkItemAttentionReason,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { ATTENTION_PAGE_SIZE } from "@/lib/factory-dashboard/factory-work-attention";

/**
 * `host.work.items.attention`, one request per page the person has opened:
 * `cursors` starts at `[null]` and grows by each page's `nextCursor`. The
 * queue ignores the dashboard's period, so no window rides the request.
 *
 * Only a lone first page polls. Every later cursor pins the first page's
 * clock, so a refreshed first page beside older pages would mix two
 * snapshots and the shown-of-total count could disagree with the rows.
 */
export function useWorkItemsAttentionQueries(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly labels: readonly FactoryWorkLabel[];
  readonly reason: WorkItemAttentionReason | null;
  readonly cursors: readonly (string | null)[];
  readonly enabled: boolean;
}): Array<HostQueryResult<HostWorkItemsAttentionResponse>> {
  const viewerId = useCloudChatViewerId();
  const { epicId, labels, reason, cursors } = input;
  const requests = useMemo(
    () =>
      cursors.map((cursor) => ({
        method: "host.work.items.attention" as const,
        params: {
          epicId,
          labels: labels.length === 0 ? null : [...labels],
          reasons: reason === null ? null : [reason],
          limit: ATTENTION_PAGE_SIZE,
          cursor,
        },
      })),
    [cursors, epicId, labels, reason],
  );
  return useHostQueries<HostRpcRegistry, "host.work.items.attention">({
    client: input.client,
    requests,
    cacheKeyIdentity: viewerId,
    options: { enabled: input.enabled, poll: cursors.length === 1 },
  });
}
