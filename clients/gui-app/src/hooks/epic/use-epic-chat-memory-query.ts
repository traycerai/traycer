import { useMemo } from "react";
import type { QueryClient, UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { GetChatMemoryResponse } from "@traycer/protocol/host/epic/chat-memory";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { hostQueryKeys } from "@/lib/query-keys";

/**
 * One chat's memory text, read from the host that owns the chat. The answer
 * is the caller's own (another viewer's chat answers `null`), so the viewer
 * rides the cache key.
 */
export function useEpicChatMemory(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly enabled: boolean;
}): UseQueryResult<GetChatMemoryResponse, HostRpcError> {
  const viewerUserId = useCloudChatViewerId();
  const params = useMemo(
    () => ({ epicId: args.epicId, chatId: args.chatId }),
    [args.epicId, args.chatId],
  );
  return useHostQuery<HostRpcRegistry, "epic.getChatMemory">({
    cacheKeyIdentity: [viewerUserId],
    client: args.client,
    method: "epic.getChatMemory",
    params,
    options: {
      enabled: args.enabled && viewerUserId.length > 0,
      refetchOnWindowFocus: false,
      // A host predating the method refuses it for good.
      retry: (failureCount, error) =>
        error.code !== "E_HOST_UNSUPPORTED" && failureCount < 2,
    },
  });
}

export function invalidateEpicChatMemory(
  queryClient: QueryClient,
  hostId: string | null,
): void {
  void queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(hostId, "epic.getChatMemory"),
  });
}
