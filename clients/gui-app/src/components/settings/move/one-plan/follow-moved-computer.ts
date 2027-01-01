import type { ResolvedEnvironmentPick } from "@/components/settings/environments/environments-page-model";
import { openHostPage } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/**
 * A confirmed move follows the computer into its Overview. Both writes
 * belong to the press, even if its answer arrived after a reload.
 */
export function followMovedComputer(input: {
  readonly hostId: string;
  readonly hostName: string;
  readonly destination: { readonly kind: "team" | "personal" | "local" };
  readonly targetEnvironmentId: string | null;
  readonly act: number;
  readonly commitGeneration: number;
  readonly joiningClaim?: boolean;
}): void {
  const { hostId, hostName, destination, targetEnvironmentId, act } = input;
  const picks = useSettingsEnvironmentPickStore.getState();
  if (picks.acts !== act) return;
  let configuration: ResolvedEnvironmentPick | null = null;
  if (destination.kind === "local") {
    configuration = { kind: "local", hostId, hostName };
  } else if (destination.kind === "personal") {
    configuration = { kind: "personal" };
  } else if (targetEnvironmentId !== null) {
    configuration = { kind: "team", environmentId: targetEnvironmentId };
  }
  if (configuration !== null)
    picks.followMove({
      act,
      hostId,
      configuration,
      commitGeneration: input.commitGeneration,
      ...(input.joiningClaim ? { joiningClaimName: hostName } : {}),
    });
  if (useSettingsEnvironmentPickStore.getState().acts !== act) return;
  openHostPage({
    followInPlace: true,
    hostId,
    confirmedPlacement:
      configuration === null ? undefined : { configuration, hostName },
    tab: "overview",
    returnTo: null,
  });
}
