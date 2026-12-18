import { createContext, useContext } from "react";
import type { HostOverrideSummaryEntry } from "@/hooks/environment/use-host-overrides-summary-query";

export interface HostOverviewPageContextValue {
  /** Authoritative cloud environment ID, or `null` when the host's settings are local (`Local` pick or `Still local` computer). */
  readonly environmentId: string | null;
  readonly isLocalSettingsHost: boolean;
  readonly environmentName: string;
  readonly isTeamEnvironment: boolean;
  readonly isStillLocal: boolean;
  readonly isStillLocalViewedFromPersonal: boolean;
  readonly onOpenStillLocalSettings: (() => void) | null;
  readonly duplicateShortId: string | null;
  /** The selected row's version line, shown on its Auto-update row. */
  readonly versionLine: string | null;
  readonly overrideEntries: readonly HostOverrideSummaryEntry[];
}

export const HostOverviewPageContext =
  createContext<HostOverviewPageContextValue | null>(null);

export function useHostOverviewPageContext(): HostOverviewPageContextValue | null {
  return useContext(HostOverviewPageContext);
}
