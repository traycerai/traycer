import { useMemo } from "react";
import { toast } from "sonner";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ChatConnectorProposalRequest,
  ChatConnectorProposalResponse,
} from "@traycer/protocol/host/chat/connector-proposal";
import type {
  ChatTriggerProposalRequest,
  ChatTriggerProposalResponse,
} from "@traycer/protocol/host/chat/trigger-proposal";
import type { ChatTileSessionValue } from "@/components/chat/chat-tile-session-context";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import { connectorProposalMutationKeys } from "@/lib/query-keys";
import type { ChatSessionAddress } from "@/stores/chats/session-registry";

function chatIdOf(address: ChatSessionAddress): string {
  return typeof address === "string" ? address : address.chatId;
}

/** The task and chat a proposal's card is drawn in. */
export function proposalSubjectOf(session: ChatTileSessionValue | null): {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: null;
} {
  if (session === null) {
    return { taskId: "", chatId: "", ownerUserId: null };
  }
  return {
    taskId: session.epicId,
    chatId: chatIdOf(session.address),
    ownerUserId: null,
  };
}

export function proposalDismissRequest(
  session: ChatTileSessionValue,
  blockId: string,
): ChatConnectorProposalRequest {
  return {
    epicId: session.epicId,
    chatId: chatIdOf(session.address),
    blockId,
    action: "dismiss",
  };
}

const REOPEN_FAILED = "Couldn’t reopen this request";
type ProposalRequest =
  | ChatConnectorProposalRequest
  | ChatTriggerProposalRequest;

export const proposalReopenFeedback = {
  onError(error: HostRpcError, request: ProposalRequest) {
    if (request.action === "reopen") toastFromHostError(error, REOPEN_FAILED);
  },
  onSuccess(
    response: ChatConnectorProposalResponse | ChatTriggerProposalResponse,
    request: ProposalRequest,
  ) {
    if (request.action !== "reopen") return;
    if (response.kind !== "proposal" || response.proposal.dismissed)
      toast.error(REOPEN_FAILED);
  },
};

/** Dismiss, reopen or report repository access on the chat's own computer. */
export function useProposalDismiss(
  session: ChatTileSessionValue | null,
  blockId: string,
) {
  const binding = useHostBinding();
  const { taskId, chatId } = proposalSubjectOf(session);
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
      ...proposalReopenFeedback,
      mutationKey: connectorProposalMutationKeys.dismiss({
        hostId: sessionHostId ?? "",
        epicId: taskId,
        chatId,
        blockId,
      }),
    },
  });

  return {
    dismissMutation,
    hostCanDismiss: client !== null && dismissSupported,
  };
}
