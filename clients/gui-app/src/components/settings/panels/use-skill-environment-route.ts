import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useEnvironmentHostReadQuery } from "@/hooks/environment/use-environment-host-read-query";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import type { ServedSkillEnvironment } from "./provider-skill-composer-model";

interface SkillEnvironmentRoute {
  /**
   * The host answers `environment.status`, which a build without environments
   * never does. Such a host only reads the shared folder; one without it still
   * writes there, and has no environment to offer. `null` until its manifest
   * arrives, when neither is known: offer no shared-folder action and word no
   * refusal.
   */
  readonly hostRunsEnvironments: boolean | null;
  /** What this host serves, once known; the composer writes nowhere else. */
  readonly served: ServedSkillEnvironment | null;
  readonly hostClient: HostClient<HostRpcRegistry>;
}

/** How a provider's Skills tab reaches the environment this host serves. */
export function useSkillEnvironmentRoute(): SkillEnvironmentRoute {
  const hostClient = useHostClient();
  const status = useHostNegotiatedMethodVersion(
    hostClient,
    "environment.status",
  );
  const hostRunsEnvironments = status === null ? null : status !== false;
  const hostId = useRequesterHostId(hostClient);
  const bindingReadable =
    useHostMethodSupport(hostId, "environment.host.read") === true;
  const bindingUsable = hostRunsEnvironments === true && bindingReadable;
  const binding = useEnvironmentHostReadQuery(
    hostClient,
    hostId,
    bindingUsable,
  );
  // A disabled read still answers from the cache, which the host picker primes
  // for a host this client has not negotiated with. A host that runs its own
  // settings is in no environment, so it offers none to add a skill to.
  const environment =
    bindingUsable && binding.kind === "binding"
      ? binding.query.data?.environment
      : undefined;
  const served: ServedSkillEnvironment | null =
    environment === undefined
      ? null
      : {
          environmentId: environment.environmentId,
          name:
            environment.ownerKind === "user" ? "Personal" : environment.label,
          team: environment.ownerKind !== "user",
        };
  return { hostRunsEnvironments, served, hostClient };
}
