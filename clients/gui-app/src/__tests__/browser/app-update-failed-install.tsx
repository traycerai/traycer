import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { create } from "zustand";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { DesktopDialogHost } from "@/components/layout/dialogs/desktop-dialog-host";
import { MigrationBlockingModalHost } from "@/components/layout/dialogs/migration-blocking-modal-host";
import { WindowHostModal } from "@/components/layout/dialogs/window-host-modal";
import { AppUpdateHeaderButton } from "@/components/layout/header/app-update-button";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useMigrationRunStore } from "@/stores/migration/migration-run-store";
import type {
  DesktopAppUpdatesBridge,
  DesktopAppUpdateSnapshot,
} from "@/lib/windows/types";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The card that asks for a newer app, over a Linux install that failed and
 * needs a manual step. `?face=header` draws the window's update button alone.
 */
const face = new URLSearchParams(location.search).get("face");

const useCardDrawn = create<boolean>(() => face !== "header");

declare global {
  interface Window {
    __appUpdateFailedInstall?: {
      readonly askAboutUnsavedWork: () => void;
      readonly runMigrationInAnotherWindow: (running: boolean) => void;
      readonly drawCard: () => void;
    };
  }
}

window.__appUpdateFailedInstall = {
  askAboutUnsavedWork: () => {
    useDesktopDialogStore.getState().openUpdateUnsyncedConfirm({
      epics: [
        {
          epicId: "epic-1",
          title: "Release notes",
          queueSize: 1,
          isDirty: true,
          unsyncable: true,
        },
      ],
    });
  },
  runMigrationInAnotherWindow: (running) => {
    useMigrationRunStore.getState().setRemoteRunning(running);
  },
  drawCard: () => {
    useCardDrawn.setState(true);
  },
};

const snapshot: DesktopAppUpdateSnapshot = {
  sequence: 1,
  status: "error",
  currentVersion: "2.0.0",
  allowPrerelease: false,
  latestVersion: "2.0.1",
  latestCompatibilityEpoch: 6,
  downloadProgress: null,
  installBlockedReason: null,
  installGuidance: {
    summary:
      "Traycer downloaded v2.0.1, but this install can't apply it automatically - one manual step finishes it.",
    steps: [
      "Open a terminal.",
      "Run the command below to install the update.",
      "Restart Traycer once it completes.",
    ],
    command:
      'sudo dpkg -i "/home/user/.cache/updater/pending/traycer-desktop-2.0.1-linux-amd64.deb"',
    releaseUrl: "https://example.invalid/releases",
  },
  installInFlight: false,
  errorMessage:
    "Traycer couldn't finish installing the update automatically. Follow the instructions below to finish it manually.",
  lastCheckedAt: "2026-01-01T00:00:00.000Z",
  lastCheckIntent: "manual",
};

const answer = (): Promise<DesktopAppUpdateSnapshot> =>
  Promise.resolve(snapshot);

const appUpdates: DesktopAppUpdatesBridge = {
  getSnapshot: answer,
  checkForUpdates: answer,
  downloadUpdate: answer,
  installUpdate: answer,
  setAllowPrerelease: () => Promise.resolve({ outcome: "unchanged", snapshot }),
  resolveCompatRecovery: () =>
    Promise.resolve({
      route: "update-available",
      rcCandidateVersion: null,
      stagedVersion: null,
    }),
  onChange: () => ({ dispose: () => undefined }),
};

const runnerHost = Object.assign(
  new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  }),
  { appUpdates },
);

useDesktopDialogStore.getState().setReportIssueAvailable(true);

const noop = (): void => undefined;

function UpdateCard(): ReactElement {
  return (
    <WindowHostModal
      cause="no-usable-host"
      variant={{
        kind: "update-client",
        hostId: "local-host",
        isTargetHost: true,
        requirement: {
          minimumCompatibilityEpoch: 6,
          observedCompatibilityEpoch: 5,
          failure: "below-minimum",
          observedClientKind: "desktop",
          observedClientAppVersion: "2.0.0",
          observedClientAppVersionStatus: "valid",
          // oxlint-disable-next-line typescript/no-deprecated -- Required null placeholder retained for shipped-client wire compatibility.
          minimumKnownClientAppVersion: null,
          // oxlint-disable-next-line typescript/no-deprecated -- Required null placeholder retained for shipped-client wire compatibility.
          upgradeChannel: null,
          hostReleaseChannel: "stable",
        },
      }}
      failureBody={null}
      onRetry={null}
      retryPending={false}
      onOpenSettings={noop}
      showReportIssue
      settingsEmphasis="button"
    />
  );
}

const queryClient = createPageQueryClient();

export function Fixture(): ReactElement {
  const cardDrawn = useCardDrawn();
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <div className="flex h-full justify-end bg-background p-4 text-foreground">
            <AppUpdateHeaderButton layout="icon" />
          </div>
          <DesktopDialogHost />
          {cardDrawn ? <UpdateCard /> : null}
          <MigrationBlockingModalHost />
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Fixture }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<RouterProvider router={router} />);
