import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  SetChatMemoryRequest,
  SetChatMemoryResponse,
} from "@traycer/protocol/host/epic/chat-memory";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { invalidateEpicChatMemory } from "@/hooks/epic/use-epic-chat-memory-query";
import {
  useEpicRecordMutationClient,
  type EpicRecordMutationTarget,
} from "@/hooks/epic/use-epic-record-mutation-client";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys";

export type SetChatMemoryMutationInput = SetChatMemoryRequest &
  EpicRecordMutationTarget;

/** `epic.setChatMemory` on the chat's owning host. */
export function useEpicSetChatMemory(): UseMutationResult<
  SetChatMemoryResponse,
  HostRpcError,
  SetChatMemoryMutationInput,
  EpicRecordMutationTarget
> {
  const client = useEpicRecordMutationClient();
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "epic.setChatMemory",
    EpicRecordMutationTarget,
    SetChatMemoryMutationInput
  >({
    client,
    method: "epic.setChatMemory",
    mapVariables: ({ epicId, chatId, memory }) => ({ epicId, chatId, memory }),
    options: {
      mutationKey: epicMutationKeys.setChatMemory(),
      onMutate: ({ hostId }) => ({ hostId }),
      onSuccess: (_data, _variables, ctx) => {
        invalidateEpicChatMemory(queryClient, ctx.hostId);
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't save the memory.");
      },
    },
  });
}
