import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostNeedsUpdateToStart } from "@/lib/host/older-host";
import { readSurfacePinFleet } from "@/lib/host/surface-pin-fleet";
import { isSurfacePinDeposed } from "@/stores/host/surface-host-selection-store";

/**
 * The first of `candidates` a new bot can open on now, passing over one that
 * needs an update while another of them does not; `null` when none can.
 */
export function firstHostForNewBot(
  candidates: readonly (string | null)[],
): string | null {
  const fleet = readSurfacePinFleet();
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
