import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  ActivateInstalledOk,
  ApplyStagedOk,
  BusyContinuation,
  IRunnerHost,
  MutationOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import type { AuthService } from "@/lib/auth/auth-service";
import { useCloseTabFlow } from "@/components/layout/dialogs/use-close-tab-flow";
import { useAuthService } from "@/lib/host";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { resolveDesktopMenuBridge } from "@/lib/windows/desktop-capabilities";
import type {
  DesktopMenuCommandId,
  DesktopMenuCommandPayload,
} from "@/lib/windows/types";
import {
  advanceActiveTileFind,
  openActiveTileFind,
} from "@/lib/commands/tile-find";
import { openShellSettings } from "@/lib/commands/actions/open-shell-settings";
import { resolveShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { closeLayoutEditorForCloseTabChord } from "@/lib/layout/editor-session";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { LocalHostRestartFlow } from "@/components/host/local-host-restart-flow";
import { olderHostBusy } from "@/lib/host/older-host-work";
import { HostUpdateBusyDialog } from "@/components/host/host-update-busy-dialog";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useRunnerApplyStaged } from "@/hooks/runner/use-runner-apply-staged-mutation";
import { useRunnerActivateInstalled } from "@/hooks/runner/use-runner-activate-installed-mutation";
import {
  isHostServiceNotice,
  toastHostServiceNotice,
} from "@/lib/host/host-service-notice";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";

type MenuUpdateIntent = "apply" | "activate";

interface MenuBusyState {
  readonly intent: MenuUpdateIntent;
  readonly continuation: BusyContinuation;
  readonly message: string;
}

interface HostWithRequestClose extends IRunnerHost {
  readonly windows: {
    requestClose(windowId: string): Promise<void>;
  };
}

interface HostWithRequestNew extends IRunnerHost {
  readonly windows: {
    requestNew(initialRoute: string | null): Promise<void>;
  };
}

function hostHasRequestClose(host: IRunnerHost): host is HostWithRequestClose {
  if (!("windows" in host)) return false;
  const windows: unknown = host.windows;
  return (
    windows !== null &&
    typeof windows === "object" &&
    "requestClose" in windows &&
    typeof (windows as Record<string, unknown>).requestClose === "function"
  );
}

function hostHasRequestNew(host: IRunnerHost): host is HostWithRequestNew {
  if (!("windows" in host)) return false;
  const windows: unknown = host.windows;
  return (
    windows !== null &&
    typeof windows === "object" &&
    "requestNew" in windows &&
    typeof (windows as Record<string, unknown>).requestNew === "function"
  );
}

/**
 * Routes native menu commands to renderer-owned actions. Mounted at the router
 * root (`RootComponent`), OUTSIDE the page's `HostReadyGate`, so menu commands
 * keep working while the host is still being set up (the gate replaces only the
 * page, not the root-route bridges).
 */
export function MenuCommandListener() {
  const runnerHost = useRunnerHost();
  const authService = useAuthService();
  const navigate = useNavigate();
  const closeTabFlow = useCloseTabFlow();
  const queryClient = useQueryClient();
  const openAboutDetails = useDesktopDialogStore(
    (state) => state.openAboutDetails,
  );
  const openLogs = useDesktopDialogStore((state) => state.openLogs);
  const openEpicInNewWindow = useDesktopDialogStore(
    (state) => state.openEpicInNewWindow,
  );
  const management = runnerHost.hostManagement;
  const status = useRunnerHostControllerStatusQuery().data;
  const [pendingHostRestart, setPendingHostRestart] = useState<boolean>(false);
  const [busy, setBusy] = useState<MenuBusyState | null>(null);

  const applyStagedMutation = useRunnerApplyStaged();
  const activateInstalledMutation = useRunnerActivateInstalled();

  const invalidateHostUpdateQueries = useCallback((): void => {
    if (management === null) return;
    void queryClient.invalidateQueries({
      queryKey: runnerQueryKeys.hostAvailableVersionsScope(management),
    });
    void queryClient.invalidateQueries({
      queryKey: runnerQueryKeys.hostRegistryUpdate(management),
    });
    void queryClient.invalidateQueries({
      queryKey: runnerQueryKeys.hostInstalledRecord(management),
    });
  }, [management, queryClient]);

  const handleApplyOutcome = useCallback(
    (outcome: MutationOutcome<ApplyStagedOk>): void => {
      if (outcome.kind === "ok") {
        Analytics.getInstance().track(AnalyticsEvent.HostUpdateSucceeded, null);
        toast.success(`Updated host to v${outcome.value.appliedVersion}`);
        setBusy(null);
        invalidateHostUpdateQueries();
        return;
      }
      if (outcome.kind === "busy") {
        setBusy({
          intent: "apply",
          continuation: outcome.continuation,
          message: outcome.message,
        });
        return;
      }
      setBusy(null);
      // A disabled task or another user's task: a notice, not a failed update.
      if (outcome.kind === "deferred" && isHostServiceNotice(outcome.message)) {
        toastHostServiceNotice(outcome.message);
        invalidateHostUpdateQueries();
        return;
      }
      Analytics.getInstance().track(AnalyticsEvent.HostUpdateFailed, {
        blocker: "unknown",
      });
      toast.error(outcome.message);
    },
    [invalidateHostUpdateQueries],
  );

  const handleActivateOutcome = useCallback(
    (outcome: MutationOutcome<ActivateInstalledOk>): void => {
      if (outcome.kind === "ok") {
        if (outcome.value.activated) {
          Analytics.getInstance().track(
            AnalyticsEvent.HostUpdateSucceeded,
            null,
          );
          toast.success("Host activated");
        }
        setBusy(null);
        invalidateHostUpdateQueries();
        return;
      }
      if (outcome.kind === "busy") {
        setBusy({
          intent: "activate",
          continuation: outcome.continuation,
          message: outcome.message,
        });
        return;
      }
      setBusy(null);
      // A disabled task or another user's task: a notice, not a failed update.
      if (outcome.kind === "deferred" && isHostServiceNotice(outcome.message)) {
        toastHostServiceNotice(outcome.message);
        invalidateHostUpdateQueries();
        return;
      }
      Analytics.getInstance().track(AnalyticsEvent.HostUpdateFailed, {
        blocker: "unknown",
      });
      toast.error(outcome.message);
    },
    [invalidateHostUpdateQueries],
  );

  const runApply = useCallback(
    (force: boolean): void => {
      Analytics.getInstance().track(AnalyticsEvent.HostUpdateStarted, {
        source: "native_menu",
      });
      applyStagedMutation.mutate(
        { trigger: "manual", force },
        { onSuccess: handleApplyOutcome },
      );
    },
    [applyStagedMutation, handleApplyOutcome],
  );

  const runActivate = useCallback(
    (force: boolean): void => {
      Analytics.getInstance().track(AnalyticsEvent.HostUpdateStarted, {
        source: "native_menu",
      });
      activateInstalledMutation.mutate(
        { force, retryWhenIdle: false },
        { onSuccess: handleActivateOutcome },
      );
    },
    [activateInstalledMutation, handleActivateOutcome],
  );

  useEffect(() => {
    const menu = resolveDesktopMenuBridge(runnerHost);
    if (menu === null) {
      return;
    }
    // "Update to X" gates on `updateReady`/activation debt (see
    // `deriveHostUpdateMenuVersion` in the main-process menu state), and a
    // ready update always supersedes debt - so the click here follows the
    // same priority without needing the command payload to carry which one
    // it was.
    const installHostUpdate = (): void => {
      if (status?.updateReady === true) {
        runApply(false);
        return;
      }
      if (
        status?.activation === "pendingActivation" ||
        status?.activation === "activationUnknown"
      ) {
        runActivate(false);
      }
    };
    const subscription = menu.onCommand((payload) => {
      if (payload.command === "app.whatsNew") {
        useWhatsNewStore
          .getState()
          .openAgain(accountUserId(useAuthStore.getState()));
        return;
      }
      handleMenuCommand(payload, {
        authService,
        signOut: () => {
          void useSignOutConfirmStore
            .getState()
            .signOut(queryClient, authService.prepareSignOut());
        },
        navigateSettings: () => {
          // Signed out there is no tab host to open Settings in:
          // `TabNavigationRouteBridge` mounts only when admitted, so an
          // activation would queue and never run. The one setting that applies
          // is this machine's quit behaviour, and its route answers for itself
          // - it hands off to Settings ▸ General once admitted, and sends a
          // surface without the card to `/`.
          //
          // Admission is read when the command ARRIVES, not when this handler
          // subscribed: a tray "Sign out" followed by "Settings…" can land
          // before React has re-rendered with the new status.
          const auth = useAuthStore.getState();
          const admission = resolveShellLocalPlaneAdmission(
            auth.status,
            runnerHost.hasLocalHost,
            auth.hostRefusedHeldBearer,
          );
          if (!admission.admitted) {
            // A refused session's shell shows the sign-in page over every
            // route, so the quit card would not appear - it would surface
            // only once a sign-in starts, in place of its device code.
            if (admission.refusal === null) {
              void navigate({ to: "/when-you-quit" });
            }
            return;
          }
          openShellSettings(navigate, undefined);
        },
        openAboutDetails,
        closeActiveTab: closeTabFlow.closeActiveTab,
        openEpicInNewWindow,
        openLogs,
        requestCloseWindow: (windowId) => {
          if (hostHasRequestClose(runnerHost)) {
            void runnerHost.windows.requestClose(windowId);
          }
        },
        requestNewWindow: () => {
          if (hostHasRequestNew(runnerHost)) {
            void runnerHost.windows.requestNew(null);
          }
        },
        openFindBar: () => {
          openActiveTileFind();
        },
        advanceFind: (forward) => {
          advanceActiveTileFind(forward ? 1 : -1);
        },
        installHostUpdate,
        requestHostRestart: () => {
          setPendingHostRestart(true);
        },
        reportIssue: () => {
          const state = useDesktopDialogStore.getState();
          if (!state.reportIssueAvailable) return;
          state.openReportIssue();
        },
      });
    });
    return () => {
      subscription.dispose();
    };
  }, [
    authService,
    queryClient,
    navigate,
    openAboutDetails,
    closeTabFlow.closeActiveTab,
    openEpicInNewWindow,
    openLogs,
    runnerHost,
    status,
    runApply,
    runActivate,
  ]);

  return (
    <>
      <LocalHostRestartFlow
        requested={pendingHostRestart}
        firstLeg="cooperative"
        onClose={() => setPendingHostRestart(false)}
      />
      <HostUpdateBusyDialog
        olderHostUpdate={olderHostBusy(status)}
        // The UPDATE commands' busy verdict (`runApply` / `runActivate`);
        // the restart command's lives in `LocalHostRestartFlow` above.
        busy={busy}
        isForcing={
          applyStagedMutation.isPending || activateInstalledMutation.isPending
        }
        onActivateOutcome={handleActivateOutcome}
        onForce={() => {
          if (busy === null) return;
          if (busy.continuation === "activate") {
            runActivate(true);
            return;
          }
          if (busy.intent === "apply") {
            runApply(true);
          } else {
            runActivate(true);
          }
        }}
        onDefer={() => {
          setBusy(null);
        }}
      />
    </>
  );
}

interface MenuCommandHandlers {
  readonly authService: AuthService;
  readonly signOut: () => void;
  readonly closeActiveTab: () => void;
  readonly navigateSettings: () => void;
  readonly openAboutDetails: () => void;
  readonly openEpicInNewWindow: () => void;
  readonly openLogs: () => void;
  readonly requestCloseWindow: (windowId: string) => void;
  readonly requestNewWindow: () => void;
  readonly openFindBar: () => void;
  readonly advanceFind: (forward: boolean) => void;
  readonly installHostUpdate: () => void;
  readonly requestHostRestart: () => void;
  readonly reportIssue: () => void;
}

const ADVANCE_FIND_DIRECTIONS: Partial<Record<DesktopMenuCommandId, boolean>> =
  {
    "view.findNext": true,
    "view.findPrevious": false,
  };

function handleMenuCommand(
  payload: DesktopMenuCommandPayload,
  handlers: MenuCommandHandlers,
): void {
  if (payload.command === "app.openSettings") {
    Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
      source: "native_menu",
      section: "general",
    });
    handlers.navigateSettings();
    return;
  }
  if (payload.command === "app.signIn") {
    Analytics.getInstance().track(AnalyticsEvent.SignInStarted, {
      source: "native_menu",
    });
    void handlers.authService.signIn();
    return;
  }
  if (payload.command === "app.signOut") {
    Analytics.getInstance().track(AnalyticsEvent.SignOutRequested, {
      source: "native_menu",
    });
    handlers.signOut();
    return;
  }
  if (payload.command === "app.openLogs") {
    Analytics.getInstance().track(AnalyticsEvent.CommandExecuted, {
      source: "native_menu",
      command: "open_logs",
    });
    handlers.openLogs();
    return;
  }
  if (payload.command === "epic.openInNewWindow") {
    handlers.openEpicInNewWindow();
    return;
  }
  if (payload.command === "epic.closeTab") {
    if (closeLayoutEditorForCloseTabChord()) return;
    handlers.closeActiveTab();
    return;
  }
  if (payload.command === "app.aboutDetails") {
    handlers.openAboutDetails();
    return;
  }
  if (payload.command === "app.reportIssue") {
    Analytics.getInstance().track(AnalyticsEvent.ReportIssueOpened, {
      source: "native_menu",
      // No in-app surface: the menu IS the entry point, and the report it
      // opens has no context to name one. `null` means "there was none", not
      // "we did not look".
      surface: null,
    });
    handlers.reportIssue();
    return;
  }
  if (payload.command === "host.installUpdate") {
    Analytics.getInstance().track(AnalyticsEvent.CommandExecuted, {
      source: "native_menu",
      command: "install_host_update",
    });
    handlers.installHostUpdate();
    return;
  }
  if (payload.command === "host.restart") {
    Analytics.getInstance().track(AnalyticsEvent.CommandExecuted, {
      source: "native_menu",
      command: "restart_host",
    });
    handlers.requestHostRestart();
    return;
  }
  if (payload.command === "window.closeWindow") {
    handlers.requestCloseWindow(payload.windowId);
    return;
  }
  if (payload.command === "epic.newWindow") {
    handlers.requestNewWindow();
    return;
  }
  if (payload.command === "view.findInPage") {
    handlers.openFindBar();
    return;
  }
  const forward = ADVANCE_FIND_DIRECTIONS[payload.command];
  if (forward !== undefined) {
    handlers.advanceFind(forward);
  }
}
