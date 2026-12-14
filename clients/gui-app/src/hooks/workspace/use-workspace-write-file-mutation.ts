import type { UseMutationResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { workspaceMutationKeys } from "@/lib/query-keys";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";

export function useWorkspaceWriteFile(
  client: HostClient<HostRpcRegistry> | null,
  permission:
    | { readonly canAct: () => boolean; readonly signal: AbortSignal }
    | undefined,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "workspace.writeFile">,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, "workspace.writeFile">
> {
  return useHostMutation<HostRpcRegistry, "workspace.writeFile">({
    client,
    method: "workspace.writeFile",
    mapVariables: (variables) => variables,
    dispatchSignalFor: () =>
      permission
        ? guardHostDispatch(
            AbortSignal.any([permission.signal]),
            permission.canAct,
          )
        : undefined,
    options: {
      mutationKey: workspaceMutationKeys.writeFile(),
    },
  });
}
