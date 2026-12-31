import type { UseMutationResult } from "@tanstack/react-query";
import type {
  RefusedChangesDismissRequest,
  RefusedChangesDismissResponse,
} from "@traycer/protocol/host/epic/refused-changes";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys";

/**
 * Takes refused changes off the host's list. The list the app shows is the
 * host's, so it changes with the next status frame and not here.
 */
export function useEpicDismissRefusedChanges(): UseMutationResult<
  RefusedChangesDismissResponse,
  HostRpcError,
  RefusedChangesDismissRequest
> {
  const client = useEpicSessionHostClient();
  return useHostMutation<HostRpcRegistry, "epic.refusedChanges.dismiss">({
    client,
    method: "epic.refusedChanges.dismiss",
    mapVariables: (variables) => variables,
    options: {
      mutationKey: epicMutationKeys.dismissRefusedChanges(),
      onError: (error) => {
        toastFromHostError(error, "Couldn't dismiss the notice.");
      },
    },
  });
}
