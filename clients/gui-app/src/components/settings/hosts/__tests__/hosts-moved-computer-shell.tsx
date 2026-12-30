import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useLayoutEffect, type ReactNode } from "react";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { OTHER_HOST_ID } from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

function SettingsShell(): ReactNode {
  const actions = useSystemTabModalActions();
  useLayoutEffect(() => {
    setSystemTabModalApi({
      ...actions,
      active: null,
      isOverlayActive: (kind) => kind === "settings",
    });
    return () => setSystemTabModalApi(null);
  }, [actions]);
  const section = useSettingsSectionStore((s) => s.section);
  return <SettingsModalContent section={section ?? "host"} />;
}

/** A rendered Personal list can precede this Mac's first status after reload. */
function PersonalListProbe(): ReactNode {
  const membership = useHostsRunningConfiguration({ kind: "personal" }, true);
  return membership.state === "ready" &&
    membership.thisComputerUnread &&
    membership.hosts.some((host) => host.hostId === OTHER_HOST_ID) ? (
    <span data-testid="personal-list-before-mac-status" />
  ) : null;
}

export function MovedComputerShell({
  harness,
  probePersonal,
  children,
}: {
  readonly harness: TeamPageHarness;
  readonly probePersonal: boolean;
  /** What a suite mounts beside Settings, as the app root does. */
  readonly children: ReactNode;
}): ReactNode {
  return (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <TooltipProvider>
          <SettingsEnvironmentPickPersistLifecycleBridge />
          <SettingsShell />
          {probePersonal ? <PersonalListProbe /> : null}
          <OnePlanMoveDialog />
          <MoveProgressDialog />
          {children}
        </TooltipProvider>
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}
