import { useCallback, type ReactNode } from "react";
import type { ChatSessionAnchor } from "@traycer/protocol/persistence/epic/schemas";
import type { FollowedAccounts } from "@/hooks/providers/use-providers-list-query";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import {
  resolveProfilePin,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import {
  TombstonedProfileContext,
  type TombstonedProfileVerdict,
} from "@/components/chat/use-tombstoned-profile-label";

function resolveTombstonedProfileLabel(
  anchor: ChatSessionAnchor,
  providers: FollowedAccounts["providers"],
  removedProfiles: readonly RemovedProviderProfile[],
  hostId: string,
): TombstonedProfileVerdict | null {
  if (anchor.profileId === null) return null;
  const providerId = providerCliIdForHarness(anchor.harnessId);
  if (providerId === null) return null;
  // Require enumerated profiles first. A missing or loading provider cannot
  // establish that a profile was removed.
  const state = providers.find((p) => p.providerId === providerId);
  if (state === undefined || state.profiles.length === 0) return null;
  // Moves, forks and clones preserve the anchor's origin host. Check it
  // before matching because host-local profile IDs can collide.
  // Legacy anchors also require hostId, so no fallback is needed.
  if (anchor.hostId !== hostId) return null;
  const label = anchor.labelSnapshot ?? "profile";
  // A profile folded into a row that lists the anchor's id as an alias is the
  // same account. Only a removal this host records is called removed: an id
  // the list neither lists nor records proves nothing about the account.
  const pin = resolveProfilePin(
    state.profiles,
    removedProfiles.filter((entry) => entry.providerId === providerId),
    anchor.profileId,
  );
  if (pin.kind === "row") return null;
  return { label, removedOnThisHost: pin.kind === "removed" };
}

/**
 * Mount inside TabHostProvider and pair the tab host ID with its own
 * providers.list result. Outside this boundary the default stays inert.
 */
export function TombstonedProfileProvider({
  providers,
  removedProfiles,
  hostId,
  children,
}: {
  readonly providers: FollowedAccounts["providers"];
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly hostId: string;
  readonly children: ReactNode;
}) {
  const resolve = useCallback(
    (anchor: ChatSessionAnchor): TombstonedProfileVerdict | null =>
      resolveTombstonedProfileLabel(anchor, providers, removedProfiles, hostId),
    [hostId, providers, removedProfiles],
  );
  return (
    <TombstonedProfileContext.Provider value={resolve}>
      {children}
    </TombstonedProfileContext.Provider>
  );
}
