import { openHostPage } from "@/stores/settings/hosts-page-store";
import type { MoveDestination } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/**
 * Settings follows a computer whose move committed: the Environment pick
 * names its destination, and the Hosts page opens on it there. The pick is
 * the window's saved one (`SettingsEnvironmentPickPersistLifecycleBridge`),
 * so a reload opens on the destination too. Opening the page carries the
 * computer into Settings by name, and the page selects it once the
 * destination lists it.
 */
export function followMovedComputer(input: {
  readonly hostId: string;
  readonly hostName: string;
  readonly destination: MoveDestination;
  readonly targetEnvironmentId: string | null;
}): void {
  const setPick = useSettingsEnvironmentPickStore.getState().setPick;
  if (input.destination.kind === "local") {
    setPick({
      kind: "local",
      hostId: input.hostId,
      hostName: input.hostName,
    });
  } else if (input.destination.kind === "personal") {
    setPick({ kind: "personal" });
  } else if (input.targetEnvironmentId !== null) {
    setPick({ kind: "team", environmentId: input.targetEnvironmentId });
  }
  openHostPage({
    hostId: input.hostId,
    tab: "overview",
    providerId: null,
    segment: null,
    focusKey: null,
    returnTo: null,
    hostFilter: null,
    hostFilterLabel: null,
  });
}
