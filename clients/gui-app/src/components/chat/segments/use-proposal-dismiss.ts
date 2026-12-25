import { useMemo } from "react";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import type { ChatTileSessionValue } from "@/components/chat/chat-tile-session-context";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { connectorProposalMutationKeys } from "@/lib/query-keys";
import type { ChatSessionAddress } from "@/stores/chats/session-registry";

export function chatIdOf(address: ChatSessionAddress): string {
  return typeof address === "string" ? address : address.chatId;
}

/**
 * Dismisses the proposal `blockId` holds, or reports the repository it asked
 * for as added, on the computer its chat is on.
 */
export function useProposalDismiss(
  session: ChatTileSessionValue | null,
  blockId: string,
) {
  const binding = useHostBinding();
  const sessionHostId = session === null ? null : session.hostId;
  const client = useMemo(
    () =>
      sessionHostId === null
        ? null
        : resolveNamedHostClient(binding, sessionHostId),
    [binding, sessionHostId],
  );
  // A host without the method is offered no Dismiss.
  const dismissSupported = useHostSupportsMethod(
    sessionHostId,
    "chat.connectorProposal",
  );
  const dismissMutation = useHostMutation({
    client,
    method: "chat.connectorProposal",
    mapVariables: (request: ChatConnectorProposalRequest) => request,
    options: {
      mutationKey: connectorProposalMutationKeys.dismiss({
        hostId: sessionHostId ?? "",
        epicId: session === null ? "" : session.epicId,
        chatId: session === null ? "" : chatIdOf(session.address),
        blockId,
      }),
    },
  });

  return {
    dismissMutation,
    hostCanDismiss: client !== null && dismissSupported,
  };
}
