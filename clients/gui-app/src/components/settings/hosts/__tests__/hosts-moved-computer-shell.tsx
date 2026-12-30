import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useLayoutEffect, type ReactNode } from "react";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { OTHER_HOST_ID } from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import {
  createRootRoute,
  createRouter,
  createMemoryHistory,
  createRoute,
  RouterProvider,
} from "@tanstack/react-router";
import { SettingsSurface } from "../../settings-surface";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

function usePublishSettingsActions(): void {
  const actions = useSystemTabModalActions();
  useLayoutEffect(() => {
    setSystemTabModalApi({
      ...actions,
      active: null,
      isOverlayActive: (kind) => kind === "settings",
    });
    return () => setSystemTabModalApi(null);
  }, [actions]);
}
function SettingsShell(): ReactNode {
  usePublishSettingsActions();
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

function SettingsTab(): ReactNode {
  usePublishSettingsActions();
  return <SettingsSurface lastPath={null} />;
}

function PromotedSettings(): ReactNode {
  const section = useSettingsSectionStore((state) => state.section);
  const path = useTabsStore(
    (state) =>
      state.systemTabs.settings?.lastPath ?? `/settings/${section ?? "host"}`,
  );
  const root = createRootRoute({ component: SettingsTab });
  const host = createRoute({
    getParentRoute: () => root,
    path: "/settings/host",
  });
  const router = createRouter({
    routeTree: root.addChildren([
      host,
      createRoute({ getParentRoute: () => root, path: "/settings/shell" }),
      createRoute({ getParentRoute: () => root, path: "/settings/providers" }),
    ]),
    history: createMemoryHistory({
      initialEntries: [path],
    }),
  });
  return <RouterProvider router={router} />;
}

export function MovedComputerShell({
  harness,
  tab,
  probePersonal,
  children,
}: {
  readonly harness: TeamPageHarness;
  readonly tab?: boolean;
  readonly probePersonal: boolean;
  /** What a suite mounts beside Settings, as the app root does. */
  readonly children: ReactNode;
}): ReactNode {
  return (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <TooltipProvider>
          <SettingsEnvironmentPickPersistLifecycleBridge />
          {tab ? <PromotedSettings /> : <SettingsShell />}
          {probePersonal ? <PersonalListProbe /> : null}
          <OnePlanMoveDialog />
          <MoveProgressDialog />
          {children}
        </TooltipProvider>
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}
