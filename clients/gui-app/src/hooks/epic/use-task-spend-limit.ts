import { useCallback } from "react";
import { toast } from "sonner";
import type { SetTaskSpendLimitRequest } from "@traycer/protocol/host/epic/spend-limit";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";

/**
 * `epic.getSpendLimit` for the open limit dialog. Nothing is kept once the
 * dialog closes, so each opening shows what the task has spent by then.
 */
export function useTaskSpendLimitQuery(
  target: { readonly hostId: string; readonly taskId: string } | null,
) {
  const client = useHostClientForHostId(target?.hostId ?? null);
  return useHostQuery<HostRpcRegistry, "epic.getSpendLimit">({
    client,
    method: "epic.getSpendLimit",
    params: { epicId: target?.taskId ?? "" },
    cacheKeyIdentity: undefined,
    options: { enabled: target !== null, gcTime: 0, retry: false },
  });
}

/** The request, plus the host that serves the task. */
interface SetTaskSpendLimitVariables extends SetTaskSpendLimitRequest {
  readonly hostId: string;
}

/** `epic.setSpendLimit`, sent to the host that serves the task. */
export function useSetTaskSpendLimit() {
  const binding = useHostBinding();
  const clientForVariables = useCallback(
    (variables: SetTaskSpendLimitVariables) =>
      resolveNamedHostClient(binding, variables.hostId),
    [binding],
  );
  return useHostMutation<
    HostRpcRegistry,
    "epic.setSpendLimit",
    unknown,
    SetTaskSpendLimitVariables
  >({
    client: clientForVariables,
    method: "epic.setSpendLimit",
    mapVariables: ({ epicId, limitCredits, counts }) => ({
      epicId,
      limitCredits,
      counts,
    }),
    options: {
      onError: (error) => {
        if (error.code === "FORBIDDEN") {
          toast.error("You can't change this task's limit.");
          return;
        }
        toastFromHostError(error, "The limit was not saved.");
      },
    },
  });
}
