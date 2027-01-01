import type { UseMutationResult } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClient } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { toast } from "sonner";
import { removeResultUserMessage } from "@/components/settings/panels/provider-pack-version-manager-model";
import type { VersionManagerPanelToken } from "@/components/settings/panels/provider-pack-version-manager-presence";
import { versionManagerPanelIsMounted } from "@/components/settings/panels/provider-pack-version-manager-presence";

type RemoveRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.removePackVersion"
>;
type RemoveVariables =
  | RemoveRequest
  | (RemoveRequest & { readonly dispatchSignal: AbortSignal });

type RemovePackVersionMutationResult = UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "providers.removePackVersion">,
  HostRpcError,
  RemoveVariables,
  RemovePackVersionMutationContext
>;

interface RemovePackVersionMutationContext {
  readonly hostId: string | null;
  readonly panel: VersionManagerPanelToken | null;
}

/**
 * Delete one installed pack version's bytes.
 *
 * Typed `ok: false` results (is-current, holder-reserved, quarantine-reserved,
 * deferred-locked) are success responses the panel renders on the row — not
 * thrown host errors, so deferred-locked is never drawn as a failure.
 *
 * Real transport/host bugs do throw, and toast from HERE rather than from a
 * per-call `onError`: this panel lives inside an unforced Radix popover, so
 * closing the version menu mid-flight unmounts the mutation observer and
 * TanStack drops the per-call callback.
 *
 * `panel` is the token of the panel making the request, captured at `onMutate`
 * so delivery asks about THAT panel rather than about panels in general. Pass
 * null from any caller with no inline surface of its own: the hook then owns
 * every outcome.
 */
export function useProvidersRemovePackVersion(
  panel: VersionManagerPanelToken | null,
): RemovePackVersionMutationResult {
  return useProvidersRemovePackVersionForClient(useHostClient(), panel);
}

export function useProvidersRemovePackVersionForClient(
  client: HostClient<HostRpcRegistry> | null,
  panel: VersionManagerPanelToken | null,
): RemovePackVersionMutationResult {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "providers.removePackVersion",
    RemovePackVersionMutationContext,
    RemoveVariables
  >({
    client,
    method: "providers.removePackVersion",
    mapVariables: ({ packId, version }) => ({ packId, version }),
    dispatchSignalFor: (variables) =>
      "dispatchSignal" in variables ? variables.dispatchSignal : undefined,
    options: {
      mutationKey: providersMutationKeys.removePackVersion(),
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null, panel }),
      // A lost batch reply may still have changed the installed list.
      onSettled: (_response, error, variables, context) => {
        if (error !== null && !("dispatchSignal" in variables)) return;
        const hostId = context?.hostId ?? null;
        if (hostId !== null) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(hostId, "providers.list"),
          });
        }
      },
      onSuccess: (response, _variables, context) => {
        if (response.result.ok) return;
        // Typed refusals ride the success path, so `onError` cannot see them.
        // Only cover the case the panel cannot: the panel that asked unmounted
        // mid-flight. Another pack's panel being open is not a substitute - it
        // has no row for this version and never made the request.
        if (versionManagerPanelIsMounted(context.panel)) return;
        const message = removeResultUserMessage(response.result);
        // `deferred-locked` is not a failure - the delete is recorded and runs
        // at turnover. Toasting it as an error would contradict the row, which
        // deliberately draws it as info.
        if (response.result.code === "deferred-locked") {
          toast.info(message);
          return;
        }
        toast.error(message);
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't delete this version.");
      },
    },
  });
}
