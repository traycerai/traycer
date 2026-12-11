import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import {
  profileCommitId,
  profileSignInWithheld,
} from "@/components/providers/provider-profile-model";
import { useMemo, useState } from "react";
import { useHostEnvironmentBindings } from "@/hooks/environment/use-host-environment-bindings-query";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  projectComparisonEntry,
  scopeProfileUsageRefreshStatus,
  type ProfileDropdownUsageEntry,
  type ProfileDropdownUsagePresentation,
} from "@/components/providers/profile-dropdown-usage";
import { useProfileUsageComparison } from "@/hooks/rate-limits/use-profile-usage-comparison";
import { useSampledNow } from "@/lib/relative-time";

export interface UseProfileUsagePresentationArgs {
  /** The host that will execute the next run - forwarded verbatim to
   *  `useProfileUsageComparison`. Callers own resolving this to the right
   *  scope (default host, or a tab's lifetime-bound host). */
  readonly runTargetHostId: string | null;
  readonly providerId: ProviderId;
  /** Profiles already scoped to `runTargetHostId`'s identity. A caller whose
   *  visible profiles come from a different host (e.g. the picker's
   *  cross-host reconciliation) must resolve that before calling this hook -
   *  it performs no cross-host identity matching itself. */
  readonly profiles: ReadonlyArray<ProviderProfile>;
}

/**
 * Shared comparison-to-presentation adapter behind both the model picker and
 * the composer rate-limit warning. Wraps `useProfileUsageComparison`'s raw
 * per-profile comparison state with the stable `ProfileDropdownUsageEntry`
 * projection (`projectComparisonEntry`) and scopes each profile's own
 * pending-refresh interaction (`scopeProfileUsageRefreshStatus`) so a click
 * on one profile's Refresh never reads as pending on a sibling profile.
 *
 * Mounting this hook never itself calls `host.getRateLimitUsage` -
 * `useProfileUsageComparison` observes cache-only queries with fetching
 * disabled; this adapter only re-projects that state and re-derives the
 * comparison as `now` samples forward.
 */
export function useProfileUsagePresentation({
  runTargetHostId,
  providerId,
  profiles,
}: UseProfileUsagePresentationArgs): ProfileDropdownUsagePresentation {
  const comparison = useProfileUsageComparison({
    runTargetHostId,
    providerId,
    profiles,
  });
  const ambient = comparison.entries.get(null);
  const needsAmbientSignIn =
    providerId === "antigravity" &&
    comparison.hostId !== null &&
    ambient?.detail.kind === "unavailable" &&
    ambient.detail.usage.reason === "not_signed_in";
  const hostBindings = useHostEnvironmentBindings(
    needsAmbientSignIn ? [comparison.hostId] : [],
    needsAmbientSignIn,
  );
  const ambientCanSignIn =
    comparison.hostId !== null &&
    (hostBindings.ownSettingsHostIds.includes(comparison.hostId) ||
      hostBindings.byHostId.get(comparison.hostId)?.explicit === false);
  const { openSettings } = useSystemTabModalActions();
  const now = useSampledNow();
  const [pendingRefreshKeys, setPendingRefreshKeys] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const entries = useMemo(() => {
    const projected = new Map<string | null, ProfileDropdownUsageEntry>();
    comparison.entries.forEach((entry, profileId) => {
      const refreshKey = JSON.stringify([providerId, profileId]);
      const refresh = async (): Promise<void> => {
        setPendingRefreshKeys((current) => {
          const next = new Set(current);
          next.add(refreshKey);
          return next;
        });
        await entry.refresh().finally(() => {
          setPendingRefreshKeys((current) => {
            if (!current.has(refreshKey)) return current;
            const next = new Set(current);
            next.delete(refreshKey);
            return next;
          });
        });
      };
      const presentation = projectComparisonEntry(
        {
          ...entry,
          refreshStatus: scopeProfileUsageRefreshStatus(
            entry.refreshStatus,
            pendingRefreshKeys.has(refreshKey),
          ),
          refresh,
        },
        now,
      );
      const profile = profiles.find(
        (candidate) => profileCommitId(candidate) === profileId,
      );
      if (
        providerId === "antigravity" &&
        presentation.projection.kind === "unavailable" &&
        presentation.projection.reason === "not_signed_in"
      ) {
        const hostId = comparison.hostId;
        const canSignIn =
          hostId !== null &&
          profile !== undefined &&
          !profileSignInWithheld(profile) &&
          (profile.kind !== "ambient" || ambientCanSignIn) &&
          profile.readability?.kind !== "unreadable" &&
          profile.presence?.kind !== "revoking";
        projected.set(profileId, {
          ...presentation,
          fetchEligible: false,
          requiresSignIn: true,
          ...(canSignIn
            ? {
                onSignIn: () => {
                  const focus = useProvidersFocusStore.getState();
                  focus.setProfileFocus({
                    harnessId: providerIdToGuiHarnessId(providerId),
                    hostId,
                    profileId: profileId ?? "ambient",
                    startSignIn: true,
                  });
                  focus.setFocusTab("usage");
                  carryViewedHostIntoSettingsScope(hostId);
                  openSettings({
                    section: "providers",
                    resetToGeneral: false,
                    tab: null,
                    draft: null,
                    hostId: null,
                  });
                },
              }
            : {}),
        });
      } else {
        projected.set(profileId, presentation);
      }
    });
    return projected;
  }, [
    comparison.entries,
    comparison.hostId,
    ambientCanSignIn,
    now,
    openSettings,
    pendingRefreshKeys,
    profiles,
    providerId,
  ]);

  return useMemo<ProfileDropdownUsagePresentation>(
    () => ({ isHostReady: comparison.isReady, entries }),
    [comparison.isReady, entries],
  );
}
