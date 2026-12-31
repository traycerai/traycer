import { createContext, use } from "react";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type { RateLimitProfileSelection } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import type { StatusBarRateLimitCluster } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";
import type { LayoutArrangement } from "@/lib/layout/layout-arrangement";

interface LayoutUsage {
  readonly providerIds: ReadonlyArray<RateLimitProviderId>;
  /** The watched host's profiles per provider, for the Profiles list. */
  readonly profilesByProvider: Readonly<
    Partial<Record<RateLimitProviderId, ReadonlyArray<ProviderProfile>>>
  >;
  /** The watched host, whose accounts `shownProfiles` is keyed by, or `null`. */
  readonly hostId: string | null;
  readonly profileSelection: RateLimitProfileSelection;
  readonly cluster: StatusBarRateLimitCluster;
  readonly hostName: string;
  /**
   * The watched host's provider list needs a computer: Traycer cloud serves
   * and no computer is watched, so no list can be read.
   */
  readonly computerNeeded: boolean;
  /**
   * How the watched host's provider list stands: still on its way, read, or
   * not to be had (its last read failed, or there is no reaching the host).
   * `providerIds` keeps the last list that was read through all three.
   */
  readonly providerList: "loading" | "read" | "unavailable";
}

export const EMPTY_USAGE: LayoutUsage = {
  providerIds: [],
  profilesByProvider: {},
  hostId: null,
  profileSelection: { shownProfiles: {}, lastProfileByHarness: {} },
  cluster: { kind: "no-providers" },
  hostName: "the watched host",
  computerNeeded: false,
  providerList: "read",
};
export const LayoutUsageContext = createContext<LayoutUsage | null>(null);

export function useLayoutUsage(): LayoutUsage {
  return use(LayoutUsageContext) ?? EMPTY_USAGE;
}

/** The arrangement narrowed to the watched host's providers, for a depiction. */
export function useLiveUsageArrangement(
  arrangement: LayoutArrangement,
): LayoutArrangement {
  const { providerIds } = useLayoutUsage();
  return {
    ...arrangement,
    usageProviders: arrangement.usageProviders.filter((id) =>
      providerIds.includes(id),
    ),
  };
}
