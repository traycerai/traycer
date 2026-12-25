import { useMemo } from "react";
import { toast } from "sonner";
import type { ChatConnectorPostRequest } from "@traycer/protocol/host/chat/connector-post";
import type { ChatTileSessionValue } from "@/components/chat/chat-tile-session-context";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useHostBinding } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { connectorPostMutationKeys } from "@/lib/query-keys";

/** What a person can do about a post that did not go out. */
export interface ConnectorPostAction {
  readonly pending: boolean;
  readonly press: (action: ChatConnectorPostRequest["action"]) => void;
}

const NOT_DONE: Readonly<Record<ChatConnectorPostRequest["action"], string>> = {
  retry: "Couldn’t send it again.",
  dismiss: "Couldn’t dismiss it.",
};

/** Null where the chat's computer can't take the press. */
export function useConnectorPostAction(
  session: ChatTileSessionValue,
  blockId: string,
): ConnectorPostAction | null {
  const { epicId, address, hostId } = session;
  const chatId = typeof address === "string" ? address : address.chatId;
  const binding = useHostBinding();
  const client = useMemo(
    () => resolveNamedHostClient(binding, hostId),
    [binding, hostId],
  );
  const supported = useHostSupportsMethod(hostId, "chat.connectorPost");
  const mutation = useHostMutation({
    client,
    method: "chat.connectorPost",
    mapVariables: (request: ChatConnectorPostRequest) => request,
    options: {
      mutationKey: connectorPostMutationKeys.press({
        hostId,
        epicId,
        chatId,
        blockId,
      }),
      onSuccess: (answer, { action }) => {
        if (answer.kind === "error") toast.error(NOT_DONE[action]);
      },
      onError: (error, { action }) => {
        toastFromHostError(error, NOT_DONE[action]);
      },
    },
  });
  if (client === null || !supported) return null;
  return {
    pending: mutation.isPending,
    press: (action) => {
      mutation.mutate({ epicId, chatId, blockId, action });
    },
  };
}
