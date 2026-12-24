import {
  resolvedHostLabel,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import { useEnvironmentHostNames } from "@/hooks/environment/use-environment-host-names";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * The name a chat tile gives its host, or `null` for "the host": the
 * directory's label, and for an unreachable host the directory has no name
 * for - one that left this device's directory, or a past identity - the label
 * the host reported to an environment of the account. Never the host id.
 *
 * The environments are read only for a host the directory cannot name.
 */
export function useChatTileHostLabel(
  reachability: HostReachability,
  hostId: string,
): string | null {
  const directoryLabel = resolvedHostLabel(reachability);
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const enabled =
    directoryLabel === null &&
    reachability.status === "unreachable" &&
    authorized;
  const environmentName = useEnvironmentHostNames(enabled);
  // Off whenever the directory names the host, so this returns its label.
  return enabled ? environmentName(hostId) : directoryLabel;
}
