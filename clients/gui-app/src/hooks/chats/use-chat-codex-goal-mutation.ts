import type { UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  ChatCodexGoalAction,
  ChatCodexGoalResponse,
} from "@traycer/protocol/host/agent/gui/codex-goal";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostMutation } from "@/hooks/host/use-host-query";
import {
  readHostMethodSupport,
  useHostMethodSupport,
} from "@/hooks/host/use-host-supports-method";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  chatCodexGoalMutationKeys,
  chatCodexGoalWriteScope,
} from "@/lib/query-keys";

const METHOD = "chat.codexGoal" as const;
const GOAL_WRITE_FAILED = "Couldn't change the goal.";

/**
 * Whether the tab's host can run `chat.codexGoal`: `false` once a handshake
 * says it lacks the method, `null` while that is not yet known.
 */
export function useChatCodexGoalSupported(): boolean | null {
  return useHostMethodSupport(useTabHostId(), METHOD);
}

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
    typeof METHOD,
    unknown,
    ChatCodexGoalAction
  >({
    client,
    method: METHOD,
    mapVariables: (action) => {
      // Re-read at dispatch rather than off the press-captured render closure:
      // a write queued behind an in-flight sibling must refuse if the host's
      // manifest dropped `chat.codexGoal` before its turn arrived.
      if (readHostMethodSupport(hostId, METHOD) === false) {
        throw new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: GOAL_WRITE_FAILED,
          requestId: "client-codex-goal-unsupported",
          method: METHOD,
          fatalDetails: null,
        });
      }
      return { epicId, chatId, action };
    },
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
