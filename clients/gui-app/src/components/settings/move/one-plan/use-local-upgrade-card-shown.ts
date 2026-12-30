import { useClaimPlacementRead } from "@/hooks/auth/use-team-computers";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";

/** True while the upgrade card is shown for this host. */
export function useLocalUpgradeCardShown(hostId: string): boolean {
  const localHostId = useReactiveLocalHostId();
  const keptLocal = useOnePlanMoveStore((state) =>
    state.keptLocalHostIds.has(hostId),
  );
  const registeredCount = useRegisteredHosts().data?.hosts.length ?? 0;
  const scopeHostsCount = useHostScopeFor(WINDOW_HOST_SELECTION).hosts.length;
  const totalHosts = Math.max(registeredCount, scopeHostsCount);
  const claim = useClaimPlacementRead(hostId, false);
  return (
    (claim.data === undefined ||
      claim.data === null ||
      claim.data.state === "local") &&
    !keptLocal &&
    localHostId === hostId &&
    totalHosts > 1
  );
}
