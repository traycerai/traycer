import { useEffect, useMemo, useRef } from "react";
import { hashKey } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ChatConnectorPostRequest } from "@traycer/protocol/host/chat/connector-post";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import type { ChatTileSessionValue } from "@/components/chat/chat-tile-session-context";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useHostBinding } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { connectorPostMutationKeys } from "@/lib/query-keys";

/** What a person can do about a post that did not go out. */
export interface ConnectorPostAction {
  /** From a press until the chat shows what became of the post. */
  readonly pending: boolean;
  readonly press: (action: ChatConnectorPostRequest["action"]) => void;
}

const NOT_DONE: Readonly<Record<ChatConnectorPostRequest["action"], string>> = {
  retry: "Couldn’t send it again.",
  dismiss: "Couldn’t dismiss it.",
};

/**
 * The presses under the failed `post` of a block. Null where the chat's
 * computer can't take them.
 */
export function useConnectorPostAction(
  session: ChatTileSessionValue,
  blockId: string,
  post: ConnectorPostStamp,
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
  const { holder, take } = useWriteSlot<ChatConnectorPostRequest["action"]>();
  const releaseHeld = useRef<(() => void) | null>(null);
  const shown = hashKey([post]);
  useEffect(
    () => () => {
      releaseHeld.current?.();
      releaseHeld.current = null;
    },
    [shown],
  );
  if (client === null || !supported) return null;
  return {
    pending: holder !== null,
    press: (action) => {
      const release = take(action);
      if (release === null) return;
      releaseHeld.current = release;
      mutation.mutate(
        { epicId, chatId, blockId, action },
        {
          onSuccess: (answer) => {
            // A post the press changed is on its way to the chat.
            const changed =
              answer.kind === "post" && hashKey([answer.post]) !== shown;
            if (!changed) release();
          },
          onError: release,
        },
      );
    },
  };
}
