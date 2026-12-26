import { useMemo } from "react";
import type { QueryClient, UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isTransientHostRpcFailure,
  type HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  readCloudChatViewerId,
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { readCachedHostAnswer } from "@/hooks/host/read-cached-host-answer";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";

const METHOD = "epic.getChatTitle" as const;

interface ChatTitleRequest {
  readonly client: HostClient<HostRpcRegistry>;
  readonly taskId: string;
  readonly chatId: string;
}

/**
 * The read of one agent's title for `viewerUserId`. The title is the account's,
 * not one machine's, so in a build with a server pool the pool answers
 * whichever client is passed. The answer is the viewer's (which row the cloud
 * picks, and whether it may be read at all, differ between two accounts on one
 * installation), so its key carries the viewer.
 */
function chatTitleRead(request: ChatTitleRequest, viewerUserId: string) {
  const { client, taskId, chatId } = request;
  return {
    client: resolvePoolTierHostClient(client),
    method: METHOD,
    params: { taskId, chatId },
    cacheKeyIdentity: [viewerUserId],
  };
}

/**
 * One agent's title as the cloud holds it for the viewer: `chat: null` when the
 * viewer may not read it or it does not exist.
 *
 * The method is optional, so the read waits until the serving peer has
 * advertised it: a peer without it is never asked, and a reader keeps whatever
 * label it already had. It also waits for a cloud verdict on the viewer.
 */
export function useEpicChatTitleQuery(
  request: ChatTitleRequest,
): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "epic.getChatTitle">,
  HostRpcError
> {
  const { client, taskId, chatId } = request;
  const viewerUserId = useCloudChatViewerId();
  const read = useMemo(
    () => chatTitleRead({ client, taskId, chatId }, viewerUserId),
    [chatId, client, taskId, viewerUserId],
  );
  const servingHostId = useReactiveHostReadiness(read.client).hostId;
  const supported = useHostMethodSupport(servingHostId, METHOD) === true;
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  return useHostQuery<HostRpcRegistry, "epic.getChatTitle">({
    ...read,
    preflight: cloudVerdictPreflight(METHOD),
    options: {
      enabled: supported && cloudAuthorized && viewerUserId.length > 0,
      refetchOnWindowFocus: false,
      // A refusal is the answer; only a transport failure can recover.
      retry: (_failureCount, error) => isTransientHostRpcFailure(error),
    },
  });
}

/**
 * What {@link useEpicChatTitleQuery} last answered for the chat: no host is
 * asked. `undefined` where nothing has answered yet.
 */
export function readCachedEpicChatTitle(
  queryClient: QueryClient,
  request: ChatTitleRequest,
): ResponseOfMethod<HostRpcRegistry, typeof METHOD>["chat"] | undefined {
  return readCachedHostAnswer(
    queryClient,
    chatTitleRead(request, readCloudChatViewerId()),
  )?.chat;
}
