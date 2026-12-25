import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { SurfacePinFleetView } from "@/stores/host/surface-host-selection-store";

/** What this account's pins are judged by now, as the authority publishes it. */
export function readSurfacePinFleet(): SurfacePinFleetView {
  const { attached, leases, fleetMembership } =
    useSelectionAuthorityStore.getState();
  return {
    authorityAttached:
      attached &&
      fleetMembershipMatchesAccount(
        fleetMembership,
        useAuthStore.getState().profile?.userId ?? null,
      ),
    leases,
    membership: fleetMembership,
  };
}
