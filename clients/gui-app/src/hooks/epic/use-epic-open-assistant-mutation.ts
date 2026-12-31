import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";

/**
 * `epic.openAssistant` on `client`'s computer: answers with the signed-in
 * person's assistant task, made on the first call.
 */
export function useEpicOpenAssistant(
  client: HostClient<HostRpcRegistry> | null,
) {
  return useHostMutation<HostRpcRegistry, "epic.openAssistant">({
    client,
    method: "epic.openAssistant",
    mapVariables: (variables) => variables,
    options: {
      mutationKey: epicMutationKeys.openAssistant(),
      onError: (error) => toastFromHostError(error, "Couldn't open Tracy."),
    },
  });
}
