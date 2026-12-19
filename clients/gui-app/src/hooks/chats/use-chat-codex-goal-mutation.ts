import type { UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  ChatCodexGoalAction,
  ChatCodexGoalResponse,
} from "@traycer/protocol/host/agent/gui/codex-goal";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  chatCodexGoalMutationKeys,
  chatCodexGoalWriteScope,
} from "@/lib/query-keys";

const GOAL_WRITE_FAILED = "Couldn't change the goal.";

/**
 * `chat.codexGoal` on the tab's host. Nothing is written to a cache: the
 * goal the dock draws is the chat subscription's, and the host publishes the
 * change there. Scoped per `(hostId, epicId, chatId)` so distinct actions
 * across tiles of the same chat serialize in press order.
 */
export function useChatCodexGoalMutation(input: {
  readonly epicId: string;
  readonly chatId: string;
}): UseMutationResult<
  ChatCodexGoalResponse,
  HostRpcError,
  ChatCodexGoalAction
> {
  const hostId = useTabHostId();
  const client = useTabHostClient();
  const { epicId, chatId } = input;
  return useHostMutation<
    HostRpcRegistry,
    "chat.codexGoal",
    unknown,
    ChatCodexGoalAction
  >({
    client,
    method: "chat.codexGoal",
    mapVariables: (action) => ({ epicId, chatId, action }),
    options: {
      mutationKey: chatCodexGoalMutationKeys.control(epicId, chatId),
      scope: chatCodexGoalWriteScope(hostId, epicId, chatId),
      onSuccess: (response) => {
        if (response.outcome === "refused") toast.error(GOAL_WRITE_FAILED);
      },
      onError: (error) => {
        toastFromHostError(error, GOAL_WRITE_FAILED);
      },
    },
  });
}
