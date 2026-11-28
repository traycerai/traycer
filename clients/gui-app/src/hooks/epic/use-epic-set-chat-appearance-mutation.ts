import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  SetChatAppearanceRequest,
  SetChatAppearanceResponse,
} from "@traycer/protocol/host/epic/chat-appearance";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  useEpicRecordMutationClient,
  type EpicRecordMutationContext,
  type EpicRecordMutationTarget,
} from "@/hooks/epic/use-epic-record-mutation-client";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

export type SetChatAppearanceMutationInput = SetChatAppearanceRequest &
  EpicRecordMutationTarget;

/**
 * `epic.setChatAppearance` on the chat's owning host. The new look reaches
 * every surface through the chat records; the lists the write could have
 * changed are refreshed so it shows without waiting for the next push.
 */
export function useEpicSetChatAppearance(): UseMutationResult<
  SetChatAppearanceResponse,
  HostRpcError,
  SetChatAppearanceMutationInput,
  EpicRecordMutationContext
> {
  const client = useEpicRecordMutationClient();
  const sessionClient = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "epic.setChatAppearance",
    EpicRecordMutationContext,
    SetChatAppearanceMutationInput
  >({
    client,
    method: "epic.setChatAppearance",
    mapVariables: ({ epicId, chatId, appearance }) => ({
      epicId,
      chatId,
      appearance,
    }),
    options: {
      mutationKey: epicMutationKeys.setChatAppearance(),
      onMutate: ({ hostId }) => ({
        hostId,
        viewerHostId: sessionClient?.getActiveHostId() ?? null,
      }),
      onSuccess: (_data, variables, ctx) => {
        for (const hostId of new Set([
          ctx.hostId,
          ctx.viewerHostId,
          getOpenEpicRegistry().peek(variables.epicId)?.hostId ?? null,
        ])) {
          invalidateEpicChatRecords(queryClient, hostId);
        }
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't save the mascot.");
      },
    },
  });
}
