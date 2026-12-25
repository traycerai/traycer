import { useSyncExternalStore } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { RootLandingPage } from "@/components/layout/root-landing-page";
import { useTabHostDrawsPage } from "@/components/layout/use-tab-host-draws-page";
import {
  resolveShellLocalPlaneAdmission,
  useShellLocalPlaneAdmission,
} from "@/hooks/auth/use-shell-local-plane-admission";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  subscribeTabNavigationResolutionFailure,
  tabNavigationController,
  tabNavigationResolutionFailed,
} from "@/lib/tab-navigation";
import {
  desktopPendingLandingStartAdmission,
  desktopRestoredRouteRevision,
  noteDesktopStartupNavigation,
  subscribeDesktopRestoredRoute,
} from "@/stores/tabs/desktop-tabs-persistence";

export function DraftNewRoute() {
  const navigate = useNavigate();
  const admission = useShellLocalPlaneAdmission();
  const hydrated = useWindowsBridgeHydrated();
  const hasLocalHost = useRunnerHostOrNull()?.hasLocalHost ?? true;
  useSyncExternalStore(
    subscribeDesktopRestoredRoute,
    desktopRestoredRouteRevision,
    desktopRestoredRouteRevision,
  );
  const locationState = useRouterState({
    select: (state) => state.location.state,
  });
  const tabHostDrawsPage = useTabHostDrawsPage();
  const resolutionFailed = useSyncExternalStore(
    subscribeTabNavigationResolutionFailure,
    () => tabNavigationResolutionFailed(locationState),
    () => false,
  );

  if (resolutionFailed) return <RootLandingPage />;

  const startAdmission =
    hydrated && admission.admitted
      ? desktopPendingLandingStartAdmission()
      : null;
  if (startAdmission !== null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Button
          onClick={() => {
            const auth = useAuthStore.getState();
            if (
              desktopPendingLandingStartAdmission() !== startAdmission ||
              !resolveShellLocalPlaneAdmission(
                auth.status,
                hasLocalHost,
                auth.hostRefusedHeldBearer,
              ).admitted ||
              !tabNavigationController.hasHydrated()
            )
              return;
            if (tabNavigationController.activatePendingLandingNewTask(navigate))
              noteDesktopStartupNavigation();
          }}
        >
          New task
        </Button>
      </div>
    );
  }

  if (tabHostDrawsPage) return null;

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
    </div>
  );
}
