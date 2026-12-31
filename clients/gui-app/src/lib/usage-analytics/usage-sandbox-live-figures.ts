import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import type { SandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import { rowInConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxesPageConfigurationId } from "@/stores/sandboxes/sandboxes-page-store";

export interface UsageSandboxLiveFigures {
  readonly awake: number;
  readonly total: number;
  /** `null` while any awake sandbox's idle probe has not answered yet. */
  readonly nothingRunning: number | null;
  readonly onReview: () => void;
}

export interface OwnerLiveSandboxes {
  readonly rows: readonly SandboxSummary[];
  readonly configuration: SandboxesPageConfigurationId;
}

/**
 * Matches the app's live sandbox list to the Usage page's picked owner using
 * Settings › Sandboxes' own membership rule (`rowInConfiguration`), so the
 * idle count always matches the list "Review" opens. Returns `null` whenever
 * the list cannot honestly answer for that owner.
 */
export function resolveOwnerLiveSandboxes(input: {
  readonly owner: UsageOwnerScope;
  readonly sandboxes: readonly SandboxSummary[] | null;
  readonly configurations: SandboxConfigurations;
}): OwnerLiveSandboxes | null {
  const { owner, sandboxes, configurations } = input;
  if (sandboxes === null || owner.kind === "none") return null;
  if (
    owner.kind === "mine" ||
    owner.environmentId === configurations.personalEnvironmentId
  ) {
    if (!configurations.complete) return null;
    return {
      rows: sandboxes.filter((row) =>
        rowInConfiguration(
          row,
          { kind: "personal" },
          configurations.teamEnvironmentIds,
        ),
      ),
      configuration: { kind: "personal" },
    };
  }
  const team = configurations.configurations.find(
    (candidate) =>
      candidate.kind === "team" &&
      candidate.environmentId === owner.environmentId,
  );
  if (team !== undefined && team.kind === "team") {
    return {
      rows: sandboxes.filter((row) =>
        rowInConfiguration(row, team, configurations.teamEnvironmentIds),
      ),
      configuration: { kind: "team", teamId: team.teamId },
    };
  }
  return null;
}
