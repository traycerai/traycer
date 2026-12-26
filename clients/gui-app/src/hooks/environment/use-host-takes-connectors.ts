import {
  useHostOwnEnvironment,
  type HostPlacement,
} from "@/hooks/environment/use-host-own-environment";
import { useConnectableHostIds } from "@/hooks/host/use-connectable-host-ids";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/**
 * Whether a computer has yet to say where it is. One that can't be reached
 * never says, so it is not waited for.
 */
export function useHostPlacing(
  hostId: string,
  placement: Pick<HostPlacement, "resolved" | "failed">,
): boolean {
  const computers = useConnectableHostIds();
  return (
    !placement.resolved &&
    !placement.failed &&
    (!computers.resolved || computers.hostIds.includes(hostId))
  );
}

/**
 * Whether connectors can be offered on a computer: not on one in no
 * environment, nor before it has said where it is. False while not `enabled`.
 */
export function useHostTakesConnectors(
  hostId: string,
  enabled: boolean,
): boolean {
  const client = useHostClientForHostId(hostId);
  const placement = useHostOwnEnvironment(client, hostId, enabled);
  const placing = useHostPlacing(hostId, placement);
  return enabled && !placing && !placement.local;
}
