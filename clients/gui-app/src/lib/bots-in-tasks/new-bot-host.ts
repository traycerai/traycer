import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  isSurfacePinDeposed,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";
import { hostNeedsUpdateToStart } from "./older-computer";

/**
 * The first of `candidates` a new bot can open on now, passing over one that
 * needs an update while another of them does not; `null` when none can.
 */
export function firstHostForNewBot(
  candidates: readonly (string | null)[],
): string | null {
  const selectionAuthority = useSelectionAuthorityStore.getState();
  const membership = selectionAuthority.fleetMembership;
  const fleet: SurfacePinFleetView = {
    authorityAttached:
      selectionAuthority.attached &&
      fleetMembershipMatchesAccount(
        membership,
        useAuthStore.getState().profile?.userId ?? null,
      ),
    leases: selectionAuthority.leases,
    membership,
  };
  const usable = candidates.filter(
    (candidate): candidate is string =>
      candidate !== null &&
      candidate !== POOL_HOST_ID &&
      !isSurfacePinDeposed(candidate, fleet),
  );
  return (
    usable.find((candidate) => !hostNeedsUpdateToStart(candidate)) ??
    usable.at(0) ??
    null
  );
}
