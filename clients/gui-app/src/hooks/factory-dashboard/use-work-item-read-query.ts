import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostWorkItemsReadResponseV11 } from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";

/**
 * `host.work.items.read`: one item of this task with its history, read when
 * the person opens it. The host refuses another task's item.
 */
export function useWorkItemReadQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly itemId: string;
  readonly enabled: boolean;
}): SingleHostQueryResult<HostWorkItemsReadResponseV11> {
  const viewerId = useCloudChatViewerId();
  const { epicId, itemId } = input;
  const params = useMemo(() => ({ epicId, itemId }), [epicId, itemId]);
  return useHostQuery<HostRpcRegistry, "host.work.items.read">({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: "host.work.items.read",
    params,
    options: { enabled: input.enabled, poll: false },
  });
}
