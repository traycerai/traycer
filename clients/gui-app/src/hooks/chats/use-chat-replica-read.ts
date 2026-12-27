import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatReplicaReadResponse } from "@traycer/protocol/host/epic/chat-replica-read";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import {
  copyReadKey,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  replicaStanding,
  type ExpectedReplicaOwner,
} from "@/lib/chats/replica-identity";
import { CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/chat-content-read-response-timeout";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

export type ChatReplicaReadResult =
  | ChatReplicaReadResponse
  | {
      readonly outcome: {
        readonly status: "identity-mismatch" | "another-computers";
      };
    };

/**
 * The doc-replica fallback read for one chat (`PublishedChatTile`'s call when
 * the cloud read has already settled `unpublished`).
 *
 * An unsupported or older host answers `E_HOST_UNSUPPORTED`, same as every
 * other optional local-read here - the caller reads that as "no replica"
 * (`query.data === undefined`), same shape as `unavailable`, never an error
 * toast: a missing capability is exactly the case this fallback exists to
 * soften, not a transport failure to report.
 *
 * VIEWER-scoped like every cloud-chat read (see `use-cloud-chat-queries.ts`'s
 * privacy note), and load-bearing here for the same reason plus one: with
 * `staleTime: Infinity`, an unscoped key would hand a signed-in account the
 * PREVIOUS account's cached replica transcript forever, not merely for a GC
 * window - the renderer's auth transition invalidates host queries but does
 * not evict their data. The signed-in viewer rides the cache key, and no
 * viewer resolved means no request rather than an unattributed one.
 */

export interface UseChatReplicaReadArgs {
  readonly retryId?: string | undefined;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly enabled: boolean;
  readonly expectedOwner: ExpectedReplicaOwner;
}

export function useChatReplicaRead(
  args: UseChatReplicaReadArgs,
): UseQueryResult<ChatReplicaReadResult, HostRpcError> {
  const viewerUserId = useCloudChatViewerId();
  const params = useMemo(
    () => ({ epicId: args.epicId, chatId: args.chatId }),
    [args.epicId, args.chatId],
  );
  const { expectedOwner } = args;
  return useHostQueryWithResponseMap<
    HostRpcRegistry,
    "epic.chatReplicaRead",
    ChatReplicaReadResult
  >({
    cacheKeyIdentity: copyReadKey(
      [viewerUserId, expectedOwner.userId, expectedOwner.hostId],
      args.retryId,
    ),
    mapResponse: ({ response }) => {
      const { outcome } = response;
      if (outcome.status === "absent") return response;
      const standing = replicaStanding(
        outcome.chat,
        args.chatId,
        expectedOwner,
      );
      if (standing === "same") return response;
      return {
        outcome: {
          status:
            standing === "another-chats"
              ? "identity-mismatch"
              : "another-computers",
        },
      };
    },
    client: args.client,
    method: "epic.chatReplicaRead",
    responseTimeoutMs: CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS,
    copyReadRetryId: args.retryId,
    params,
    options: {
      ...(args.retryId === undefined ? {} : { gcTime: 0 }),
      enabled:
        args.enabled &&
        viewerUserId.length > 0 &&
        args.epicId.length > 0 &&
        args.chatId.length > 0,
      // Keep verified reads one-shot. A later open can recheck a mismatch.
      staleTime: (query) => {
        const status = query.state.data?.outcome.status;
        return status === "identity-mismatch" || status === "another-computers"
          ? 0
          : Infinity;
      },
      retry: (failureCount, error) =>
        !isUnservedMethodCode(error.code) && failureCount < 2,
    },
  });
}
