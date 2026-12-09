import type { UseQueryResult } from "@tanstack/react-query";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostQuery } from "@/hooks/host/use-host-query";

/**
 * Probes a candidate binary path for executability + version readout
 * without committing it as the override. Used by the Settings → Providers
 * panel to show "Detected v0.20.1" inline while the user is typing a
 * custom path, or the refusal saving it would meet.
 *
 * Disabled (`enabled: false`) until the candidate path is non-empty so we
 * don't spawn `<bin> --version` on every keystroke against an empty
 * string. Callers should debounce the path value before binding it here.
 */
export function useProvidersDetectVersion(args: {
  readonly candidatePath: string;
  /** Names the provider so a path its save would refuse previews that refusal. */
  readonly providerId: ProviderId;
  readonly enabled: boolean;
}): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "providers.detectVersion">,
  HostRpcError
> {
  const client = useHostClient();
  return useHostQuery<HostRpcRegistry, "providers.detectVersion">({
    cacheKeyIdentity: undefined,
    client,
    method: "providers.detectVersion",
    params: {
      candidatePath: args.candidatePath,
      providerId: args.providerId,
    },
    options: { enabled: args.enabled && args.candidatePath.length > 0 },
  });
}
