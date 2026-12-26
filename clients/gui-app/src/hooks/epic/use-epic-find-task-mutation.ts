import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";

/**
 * Looks tasks up by id on a press, asked anew each time. The caller says what
 * a failed lookup means for its press.
 */
export function useEpicFindTask(client: HostClient<HostRpcRegistry> | null) {
  return useHostMutation<HostRpcRegistry, "epic.getTaskContexts">({
    client: useTaskRecordRequester(client),
    method: "epic.getTaskContexts",
    mapVariables: (variables) => {
      cloudVerdictPreflight("epic.getTaskContexts")();
      return variables;
    },
    options: { mutationKey: epicMutationKeys.findTask() },
  });
}
