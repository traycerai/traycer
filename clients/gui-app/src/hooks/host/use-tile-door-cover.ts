import {
  findLease,
  isFallbackNobodySignedInOn,
  isServingLease,
  ownDoorCover,
  type DoorStateCoverVariant,
} from "@/lib/host/window-narration";
import { useHostClaim } from "@/hooks/host/use-host-claim";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/** Only where the window draws no cover of its own for this computer. */
export function useTileDoorCover(hostId: string): DoorStateCoverVariant | null {
  const doorState = useHostDoorState(hostId);
  const claim = useHostClaim(hostId, doorState);
  const windowHostId = useSelectionAuthorityStore(
    (state) => state.effectiveHostId ?? state.targetHostId,
  );
  const targetHostId = useSelectionAuthorityStore(
    (state) => state.targetHostId,
  );
  const serving = useSelectionAuthorityStore((state) =>
    isServingLease(findLease(state.leases, hostId)),
  );
  if (
    hostId === windowHostId &&
    !isFallbackNobodySignedInOn(targetHostId, doorState)
  )
    return null;
  return ownDoorCover(doorState, serving, claim);
}
