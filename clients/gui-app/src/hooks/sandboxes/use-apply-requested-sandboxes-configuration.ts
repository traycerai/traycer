import { useEffect, useRef } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
  type SandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  configurationForPick,
  configurationKeyOf,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  readEnvironmentPickSnapshot,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import {
  clearRequestedSandboxesConfiguration,
  sandboxSettingsRowAnchor,
  selectSandboxesTab,
  useSandboxesPageStore,
  type SandboxesPageConfigurationId,
} from "@/stores/sandboxes/sandboxes-page-store";
import { openSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

/** The group's pick for a configuration, or `null` until its team's environment is known. */
function environmentPickFor(
  configuration: SandboxesPageConfigurationId,
  configurations: readonly SandboxPageConfiguration[],
): EnvironmentPick | null {
  if (configuration.kind === "personal") return PERSONAL_PICK;
  const team = configurations.find(
    (candidate) =>
      candidate.kind === "team" && candidate.teamId === configuration.teamId,
  );
  if (team === undefined || team.kind !== "team") return null;
  return team.environmentId === null
    ? null
    : { kind: "team", environmentId: team.environmentId };
}

function sandboxEnvironmentPick(
  summary: Pick<SandboxSummary, "environmentId" | "createdBy">,
  reads: SandboxConfigurations,
): EnvironmentPick | null {
  const configuration = sandboxConfigurationOf(summary, reads);
  if (configuration !== null) {
    return environmentPickFor(configuration, reads.configurations);
  }
  // Settings also lists older Personal rows that carry no environment id.
  return reads.complete &&
    summary.environmentId === null &&
    summary.createdBy === null
    ? PERSONAL_PICK
    : null;
}

/**
 * Moves the Environment group's pick, which the page shows, to the
 * configuration a caller opened the page on, once that team's environment is
 * known, as the act that opened it (`followPick`): a pick the person made
 * meanwhile stays. A team that never resolves leaves the pick where it is.
 * Either way the page opens on its list, whichever tab was last used there.
 */
export function useApplyRequestedSandboxesConfiguration(): void {
  const reads = useSandboxConfigurations();
  const openedDetails = useRef<number | null>(null);
  const requested = useSandboxesPageStore((s) => s.requestedConfiguration);
  useEffect(() => {
    // The request and its act from one snapshot: a later opening published
    // since this render is the next effect's.
    const { requestedConfiguration, requestedAct } =
      useSandboxesPageStore.getState();
    if (requested === null || requestedConfiguration !== requested) return;
    const environment = useSettingsEnvironmentPickStore.getState();
    if (requestedAct !== environment.acts) {
      clearRequestedSandboxesConfiguration();
      return;
    }
    const summary = requested.kind === "sandbox" ? requested.summary : null;
    if (summary !== null && openedDetails.current !== requestedAct) {
      openedDetails.current = requestedAct;
      openSandboxDetails(summary.id);
    }
    const pick =
      requested.kind === "sandbox"
        ? sandboxEnvironmentPick(requested.summary, reads)
        : environmentPickFor(requested, reads.configurations);
    if (pick === null && !reads.complete) return;
    if (pick !== null) {
      environment.followPick(requestedAct, pick);
      if (summary !== null) {
        useSettingsSearchStore
          .getState()
          .requestReveal("sandboxes", sandboxSettingsRowAnchor(summary.id));
      }
    }
    const shown = configurationForPick(
      reads.configurations,
      readEnvironmentPickSnapshot(),
    );
    selectSandboxesTab(configurationKeyOf(shown), "list");
    clearRequestedSandboxesConfiguration();
  }, [reads, requested]);
}
