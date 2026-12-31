import { createContext, useContext } from "react";
import type { HostOverrideSummaryEntry } from "@/hooks/environment/use-host-overrides-summary-query";
import type { HostRowVersionFacts } from "@/components/settings/hosts/hosts-page-model";

export interface HostOverviewPageContextValue {
  /** A serving computer shown while the destination list is still loading. */
  readonly arrivingHostId?: string | null;
  /** Authoritative cloud environment ID, or `null` when the host's settings are local (`Local` pick or `Still local` computer). */
  readonly environmentId: string | null;
  readonly isLocalSettingsHost: boolean;
  readonly environmentName: string;
  readonly isTeamEnvironment: boolean;
  readonly isStillLocal: boolean;
  readonly isStillLocalViewedFromPersonal: boolean;
  readonly onOpenStillLocalSettings: (() => void) | null;
  readonly duplicateShortId: string | null;
  readonly duplicateNameCount: number;
  /** The selected row's update facts, which its Auto-update row reads. */
  readonly versionFacts: HostRowVersionFacts | null;
  /** What the host has different from its environment; `null` while not known. */
  readonly overrides: readonly HostOverrideSummaryEntry[] | null;
}

export const HostOverviewPageContext =
  createContext<HostOverviewPageContextValue | null>(null);

export function useHostOverviewPageContext(): HostOverviewPageContextValue | null {
  return useContext(HostOverviewPageContext);
}
