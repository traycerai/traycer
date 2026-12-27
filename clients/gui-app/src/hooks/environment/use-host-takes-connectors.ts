import {
  useHostOwnEnvironment,
  type HostPlacement,
} from "@/hooks/environment/use-host-own-environment";
import { useConnectableHostIds } from "@/hooks/host/use-connectable-host-ids";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";

interface ContactedHostPlacement extends HostPlacement {
  /**
   * The computer has yet to say where it is. One that can't be reached, or
   * doesn't answer, never says, so it is not waited for.
   */
  readonly placing: boolean;
}

/** Where a computer is, contacting it when nothing else has yet. */
export function useContactedHostPlacement(
  hostId: string,
  enabled: boolean | "at-once",
): ContactedHostPlacement {
  const client = useHostClientForHostId(hostId);
  const placement = useHostOwnEnvironment(client, hostId, enabled);
  const computers = useConnectableHostIds();
  const reachable = computers.hostIds.includes(hostId);
  const version = useHostDirectoryEntry(hostId)?.version ?? null;
  const supported = useHostMethodSupport(hostId, "environment.status");
  // The placement read is off until a handshake says the computer has it, so
  // it can't be the first to contact one.
  const contact = useHostCapabilityProbe({
    client,
    stale: enabled !== false && reachable && supported !== true,
    incarnation: [reachable, version],
  });
  const unanswered = supported === null && contact.isError;
  return {
    ...placement,
    placing:
      !placement.resolved &&
      !placement.failed &&
      !unanswered &&
      (!computers.resolved || reachable),
  };
}

/**
 * Whether connectors can be offered on a computer: not on one in no
 * environment, nor before it has said where it is. False while not `enabled`.
 */
export function useHostTakesConnectors(
  hostId: string,
  enabled: boolean,
): { takesConnectors: boolean; local: boolean } {
  const placement = useContactedHostPlacement(hostId, enabled);
  const local = placement.local || placement.moving;
  return { takesConnectors: enabled && !placement.placing && !local, local };
}
