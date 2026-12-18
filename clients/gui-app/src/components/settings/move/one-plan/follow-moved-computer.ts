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
}): void {
  const { hostId, hostName, destination, targetEnvironmentId, act } = input;
  const picks = useSettingsEnvironmentPickStore.getState();
  if (picks.acts !== act) return;
  if (destination.kind === "local") {
    picks.followPick(act, { kind: "local", hostId, hostName });
  } else if (destination.kind === "personal") {
    picks.followPick(act, { kind: "personal" });
  } else if (targetEnvironmentId !== null) {
    picks.followPick(act, { kind: "team", environmentId: targetEnvironmentId });
  }
  if (useSettingsEnvironmentPickStore.getState().acts !== act) return;
  openHostPage({
    hostId,
    tab: "overview",
    providerId: null,
    segment: null,
    focusKey: null,
    returnTo: null,
    hostFilter: null,
    hostFilterLabel: null,
  });
}
