import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import { useSampledNowWhen } from "@/lib/relative-time";
import { useSandboxReadsEnabled } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useGuestResourceReadings,
  type GuestResourceReading,
} from "@/stores/resources/guest-resource-readings";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";

/** A card reads only a live, already-leased stream; this does not dial a host. */
export function useSandboxGuestReading(
  hostId: string,
  active: boolean,
  expectedInstanceId: string | null,
): GuestResourceReading | null {
  const enabled = useSandboxReadsEnabled();
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const directoryEntry = useHostDirectoryEntryForHostId(hostId);
  const transportIdentity = remoteAwareOwnerIdentityKey(
    useHeldHostEntry(directoryEntry, viewerId),
    viewerId,
  );
  const reading = useGuestResourceReadings((state) => state.byHost.get(hostId));
  const publisher = useGuestResourceReadings((state) =>
    state.publishers.get(hostId),
  );
  const identityMatches =
    expectedInstanceId !== null &&
    reading?.instanceId === expectedInstanceId &&
    transportIdentity !== null &&
    reading.transportIdentity === transportIdentity;
  const usable =
    active &&
    enabled &&
    viewerId !== null &&
    reading !== undefined &&
    reading.viewerId === viewerId &&
    reading.token === publisher &&
    identityMatches;
  // The shared minute clock bounds display age to two minutes; it is held only
  // while a visible surface has a reading and adds no independent timer.
  const now = useSampledNowWhen(usable);
  if (!usable) return null;
  const age = Math.max(
    0,
    now - Math.max(reading.receivedAt, reading.carriedAt ?? 0),
  );
  return age > 60_000 ? null : reading;
}
