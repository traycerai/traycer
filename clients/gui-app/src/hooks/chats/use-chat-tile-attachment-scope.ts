import { useMemo } from "react";
import type { ChatAttachmentScopeValue } from "@/components/chat/chat-attachment-scope-context";
import { useHostBinding } from "@/lib/host";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useImageWaitsForComputer } from "@/hooks/agent/use-image-waits-for-computer";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

/**
 * Chat image and file byte reads are scoped once per tile, rather than per
 * rendered image: resolving the routed client is a directory-query
 * subscription, and a transcript can hold a hundred thumbnails. The scope
 * covers the transcript AND the composer/lower surfaces below it.
 *
 * Its peer is the one serving this session's transcript, so text and
 * attachments come from one peer: the chat's computer while it is live,
 * Traycer cloud while the chat is at rest, its computer is offline or its
 * computer evicted it. Whether the bound host is out of reach is read here
 * once, for every row that would ask the computer itself. Answers stay keyed by
 * the tile's bound host, so a
 * rendered image keeps its bytes when the serving peer changes. The peer's
 * BUILD, not just its id, goes with it: a peer can be upgraded in place under
 * the same id, and the attachment fetcher remembers its "predates
 * `epic.readChatAttachment`" verdict per build so the upgrade re-probes.
 */
export function useChatTileAttachmentScope(input: {
  readonly attachmentHostId: string | undefined;
  readonly servingHostId: string | undefined;
  readonly tabHostId: string;
  readonly tabHostClient: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatId: string;
}): ChatAttachmentScopeValue {
  const { tabHostId, tabHostClient, epicId, chatId } = input;
  const servingHostId =
    input.attachmentHostId ?? input.servingHostId ?? tabHostId;
  const binding = useHostBinding();
  const client = useMemo(
    () =>
      servingHostId === tabHostId
        ? tabHostClient
        : resolveNamedHostClient(binding, servingHostId),
    [binding, servingHostId, tabHostClient, tabHostId],
  );
  const hostVersion = useHostDirectoryEntry(servingHostId)?.version ?? null;
  const tabHostUnreachable =
    useHostReachability(tabHostId).status === "unreachable";
  const computerOutOfReach = tabHostId === POOL_HOST_ID || tabHostUnreachable;
  const imageWaitsFor = useImageWaitsForComputer(tabHostId);
  return useMemo(
    () => ({
      epicId,
      chatId,
      hostId: tabHostId,
      servingHostId,
      computerOutOfReach,
      imageWaitsFor,
      hostVersion,
      client,
    }),
    [
      chatId,
      client,
      computerOutOfReach,
      epicId,
      hostVersion,
      imageWaitsFor,
      servingHostId,
      tabHostId,
    ],
  );
}
