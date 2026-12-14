import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  navigationTarget,
  searchOnEmptyPage,
} from "@/lib/tab-navigation/__tests__/navigation-options";
import {
  clearModalApi,
  publishModalApi,
  standControllerOnAPage,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  HostControllerStatus,
  HostTrayCommand,
  IHostManagement,
  IHostTray,
  IRunnerHost,
  MutationOutcome,
  ServiceRegistrationOk,
} from "@traycer-clients/shared/platform/runner-host";
import {
  HOST_UPDATED_SERVICE_DISABLED_MESSAGE,
  SERVICE_TASK_NOT_OWNED_MESSAGE,
} from "@traycer-clients/shared/platform/host-service-notices";
import { HostTrayCommandListener } from "@/components/layout/bridges/host-tray-command-listener";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";

interface CapturedNavigate {
  readonly to: string;
  readonly replace: boolean;
  readonly state: unknown;
}

const navigateMock = vi.hoisted(() =>
  vi.fn<(options: CapturedNavigate) => void>(),
);

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

const toastErrorMock = vi.hoisted(() => vi.fn());
const toastWarningMock = vi.hoisted(() => vi.fn());
const toastInfoMock = vi.hoisted(() => vi.fn());

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: toastErrorMock,
    warning: toastWarningMock,
    info: toastInfoMock,
    message: vi.fn(),
  },
}));

interface FakeTray {
  handler: ((command: HostTrayCommand) => void) | null;
  emit: (command: HostTrayCommand) => void;
  bridge: IHostTray;
}

function createTray(): FakeTray {
  const ref: FakeTray = {
    handler: null,
    emit(command) {
      ref.handler?.(command);
    },
    bridge: {
      onCommand: (h) => {
        ref.handler = h;
        return {
          dispose: () => {
            ref.handler = null;
          },
        };
      },
    },
  };
  return ref;
}

const READY_STATUS: HostControllerStatus = {
  download: null,
  mutation: null,
  installedVersion: "1.4.0",
  latestVersion: "1.5.0",
  stagedVersion: "1.5.0",
  installedRuntimeVersion: null,
  runningRuntimeVersion: null,
  updateReady: true,
  activation: "activated",
  reachable: true,
  localAttempt: null,
  removedByUser: false,
  checkedAt: "2026-05-15T00:00:00Z",
  lastEnsureFailure: null,
  updateDeferral: null,
};

const DEBT_STATUS: HostControllerStatus = {
  ...READY_STATUS,
  stagedVersion: null,
  updateReady: false,
  activation: "pendingActivation",
};

interface ManagementOverrides {
  readonly status?: HostControllerStatus;
  readonly getHostControllerStatus?: IHostManagement["getHostControllerStatus"];
  readonly applyStaged?: IHostManagement["applyStaged"];
  readonly activateInstalled?: IHostManagement["activateInstalled"];
}

function makeManagement(overrides: ManagementOverrides): IHostManagement {
  const status = overrides.status ?? READY_STATUS;
  return {
    getHostControllerStatus:
      overrides.getHostControllerStatus ?? vi.fn(() => Promise.resolve(status)),
    convergeReady: vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { running: true, version: status.installedVersion },
      }),
    ),
    applyStaged:
      overrides.applyStaged ??
      vi.fn(() =>
        Promise.resolve({
          kind: "ok" as const,
          value: {
            appliedVersion: "1.5.0",
            runningActivated: true,
            applied: true,
          },
        }),
      ),
    activateInstalled:
      overrides.activateInstalled ??
      vi.fn(() =>
        Promise.resolve({ kind: "ok" as const, value: { activated: true } }),
      ),
    installVersion: vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { installedVersion: "1.5.0", runningActivated: true },
      }),
    ),
    uninstallHost: vi.fn(() =>
      Promise.resolve({
        kind: "uninstalled" as const,
        removedInstallDir: true,
        deregisteredService: true,
        serviceRegistrationRetained: null,
        serviceWarning: null,
      }),
    ),
    restartHost: vi.fn(() => Promise.resolve({ kind: "restarted" as const })),
    uninstallTraycer: vi.fn(() =>
      Promise.resolve({
        kind: "removed" as const,
        removedHost: true,
        deregisteredService: true,
        serviceRegistrationRetained: null,
        serviceWarning: null,
        removedLoginItem: false,
      }),
    ),
    getRemovalState: vi.fn(() => Promise.resolve({ removedByUser: false })),
    clearRemoval: vi.fn(() => Promise.resolve()),
    getHostLogs: vi.fn(() => Promise.resolve({ path: null, tail: "" })),
    runDoctor: vi.fn(() => Promise.resolve({ issues: [], ranAt: "" })),
    availableVersions: vi.fn(() =>
      Promise.resolve({
        generatedAt: "",
        latest: "1.5.0",
        platformKey: "darwin-arm64",
        manifestUrl: "",
        versions: [],
      }),
    ),
    installedRecord: vi.fn(() => Promise.resolve(null)),
    registerService: vi.fn(() =>
      Promise.resolve<MutationOutcome<ServiceRegistrationOk>>({
        kind: "ok",
        value: { registered: true },
      }),
    ),
    deregisterService: vi.fn(() => Promise.resolve()),
    registryCheck: vi.fn(() =>
      Promise.resolve({
        checkedAt: null,
        latestVersion: null,
        latestCompatibilityEpoch: null,
        installedVersion: null,
        updateAvailable: false,
        reachable: false,
        errorMessage: null,
      }),
    ),
    freePortAndRestart: vi.fn((input) =>
      Promise.resolve({ kind: "applied" as const, ...input }),
    ),
    runDoctorRepairQueued: vi.fn(() =>
      Promise.resolve({ kind: "applied" as const }),
    ),
    freePortAndRestartIfIdle: vi.fn(() =>
      Promise.resolve({
        kind: "dispatched" as const,
        outcome: { kind: "ok" as const, value: null },
      }),
    ),
    cliManifest: vi.fn(() => Promise.resolve(null)),
    maintenanceUpdateCheck: vi.fn(() =>
      Promise.reject(new Error("maintenanceUpdateCheck not implemented")),
    ),
    maintenanceDoctor: vi.fn(() =>
      Promise.reject(new Error("maintenanceDoctor not implemented")),
    ),
    maintenanceInstallationInfo: vi.fn(() =>
      Promise.reject(new Error("maintenanceInstallationInfo not implemented")),
    ),
    maintenanceInstallVersion: vi.fn(() =>
      Promise.reject(new Error("maintenanceInstallVersion not implemented")),
    ),
    restartHostIfIdle: vi.fn(() =>
      Promise.reject(new Error("restartHostIfIdle not implemented")),
    ),
    restartHostServiceIfHostIdle: vi.fn(() =>
      Promise.reject(new Error("restartHostServiceIfHostIdle not implemented")),
    ),
    runDoctorRepairIfIdle: vi.fn(() =>
      Promise.reject(new Error("runDoctorRepairIfIdle not implemented")),
    ),
    getHostName: vi.fn(() =>
      Promise.resolve({
        systemName: "test-host",
        customName: null,
        effectiveName: "test-host",
      }),
    ),
    setHostName: vi.fn((input: { readonly customName: string | null }) =>
      Promise.resolve({
        systemName: "test-host",
        customName: input.customName,
        effectiveName: input.customName ?? "test-host",
      }),
    ),
  };
}

function makeHost(tray: IHostTray, management: IHostManagement): IRunnerHost {
  // Shared `IRunnerHost` stub base so this test never has to re-declare the
  // whole surface (it grows with every runner-host addition); only the two
  // facets under test are overridden.
  return createFakeRunnerHost({
    hostTray: tray,
    hostManagement: management,
  });
}

function renderListener(host: IRunnerHost): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={host}>
        <HostTrayCommandListener />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

describe("<HostTrayCommandListener /> - mounted in __root", () => {
  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    navigateMock.mockClear();
    toastErrorMock.mockClear();
    toastWarningMock.mockClear();
    toastInfoMock.mockClear();
  });
  afterEach(() => {
    cleanup();
    clearModalApi();
    restoreWindowWidth();
    __resetTabNavigationControllerForTesting();
  });

  function emitOpenSettingsHost(): unknown {
    const tray = createTray();
    renderListener(makeHost(tray.bridge, makeManagement({})));

    act(() => {
      tray.emit({ kind: "openSettingsHost" });
    });

    const call = navigateMock.mock.calls.at(-1);
    if (call === undefined) throw new Error("expected navigation");
    return call[0];
  }

  it("subscribes to hostTray.onCommand and opens the Settings modal on Host over the current page on openSettingsHost", () => {
    standControllerOnAPage();
    publishModalApi();
    const navigation = emitOpenSettingsHost();

    expect(navigationTarget(navigation)).toBe(".");
    expect(searchOnEmptyPage(navigation)).toEqual({ settingsOverlay: true });
    expect(useSettingsSectionStore.getState().section).toBe("host");
  });

  it("navigates a phone to the Settings page on Host on openSettingsHost", () => {
    setWindowWidth(PHONE_WIDTH);

    expect(navigationTarget(emitOpenSettingsHost())).toBe("/settings/host");
  });

  it("opens a confirmation dialog for restartHost and only calls requestHostRespawn after confirm", async () => {
    // `LocalHostRestartFlow` now owns this flow (shared with the menu
    // listener). Mounted here with no `<HostRuntimeProvider>`, so
    // `useHostBinding()` reads `null` and the flow takes its ForceOnly arm:
    // confirm dispatches the bridge respawn directly, not the CLI's
    // `IHostManagement.restartHost` (that RPC belongs to the cooperative
    // Settings ▸ Overview path, exercised in `host-overview-mutations.test.tsx`).
    const tray = createTray();
    const management = makeManagement({});
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const host = Object.assign(makeHost(tray.bridge, management), {
      requestHostRespawn,
    });
    renderListener(host);

    act(() => {
      tray.emit({ kind: "restartHost" });
    });

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog).not.toBeNull();
    expect(requestHostRespawn).not.toHaveBeenCalled();
    expect(management.restartHost).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
    // The consolidation is deliberate: the OLD `management.restartHost()`
    // bridge call must never fire from this surface any more.
    expect(management.restartHost).not.toHaveBeenCalled();
    // Queueing twin, not the refusing one: a tray restart is "do it when
    // you can". `restartHostIfIdle` belongs to Settings surfaces that watch.
    expect(management.restartHostIfIdle).not.toHaveBeenCalled();
  });

  it("previews the version, submits applyStaged after confirm when a stage is updateReady", async () => {
    const tray = createTray();
    const management = makeManagement({ status: READY_STATUS });
    renderListener(makeHost(tray.bridge, management));

    // Let the controller-status query prime before the command lands, so the
    // updateReady-vs-debt branch reads real data rather than `undefined`.
    await waitFor(() => {
      expect(management.getHostControllerStatus).toHaveBeenCalled();
    });

    act(() => {
      tray.emit({ kind: "installUpdate", version: "1.5.0" });
    });

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("v1.5.0");
    expect(management.applyStaged).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(management.applyStaged).toHaveBeenCalledWith("manual", false);
    });
    expect(management.activateInstalled).not.toHaveBeenCalled();
  });

  it("submits activateInstalled instead of applyStaged when only activation debt is present", async () => {
    const tray = createTray();
    const management = makeManagement({ status: DEBT_STATUS });
    renderListener(makeHost(tray.bridge, management));

    await waitFor(() => {
      expect(management.getHostControllerStatus).toHaveBeenCalled();
    });

    act(() => {
      tray.emit({ kind: "installUpdate", version: "1.4.0" });
    });

    await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(management.activateInstalled).toHaveBeenCalledWith(false, false);
    });
    expect(management.applyStaged).not.toHaveBeenCalled();
  });

  it.each([
    ["unavailable", { ...DEBT_STATUS, activation: "unavailable" as const }],
    ["activated", { ...DEBT_STATUS, activation: "activated" as const }],
    ["undefined", undefined],
  ] as const)(
    "dismisses and refetches an invalid %s status on confirm",
    async (_label, status) => {
      const tray = createTray();
      const getHostControllerStatus: IHostManagement["getHostControllerStatus"] =
        status === undefined
          ? () => new Promise<HostControllerStatus>(() => undefined)
          : () => Promise.resolve(status);
      const getStatusSpy = vi.fn(getHostControllerStatus);
      const management = makeManagement({
        status: READY_STATUS,
        getHostControllerStatus: getStatusSpy,
      });
      renderListener(makeHost(tray.bridge, management));
      await waitFor(() => expect(getStatusSpy).toHaveBeenCalledOnce());

      act(() => tray.emit({ kind: "installUpdate", version: "1.4.0" }));
      await screen.findByTestId("confirm-destructive-dialog");
      fireEvent.click(screen.getByTestId("confirm-action"));

      await waitFor(() => {
        // An unresolved initial query deduplicates the explicit refetch; the
        // fulfilled stale-status cases execute a second controller read.
        expect(getStatusSpy).toHaveBeenCalledTimes(
          status === undefined ? 1 : 2,
        );
      });
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      expect(management.applyStaged).not.toHaveBeenCalled();
      expect(management.activateInstalled).not.toHaveBeenCalled();
    },
  );

  it("opens the Force/Defer dialog on a busy outcome, and Force re-submits with force:true", async () => {
    const tray = createTray();
    const applyStaged = vi
      .fn()
      .mockResolvedValueOnce({
        kind: "busy" as const,
        continuation: "retry-with-force" as const,
        message: "Another Traycer process is applying an update.",
      })
      .mockResolvedValueOnce({
        kind: "ok" as const,
        value: {
          appliedVersion: "1.5.0",
          runningActivated: true,
          applied: true,
        },
      });
    const management = makeManagement({ status: READY_STATUS, applyStaged });
    renderListener(makeHost(tray.bridge, management));

    await waitFor(() => {
      expect(management.getHostControllerStatus).toHaveBeenCalled();
    });

    act(() => {
      tray.emit({ kind: "installUpdate", version: "1.5.0" });
    });
    await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByTestId("confirm-action"));

    const busyDialog = await screen.findByTestId(
      "host-busy-force-defer-dialog",
    );
    // The tray's busy verdict is the UPDATE commands' (apply / activate);
    // its restart command confirms through `LocalHostRestartFlow`.
    expect(busyDialog.dataset.purpose).toBe("update");
    expect(busyDialog.textContent).toContain(
      "Another Traycer process is applying an update.",
    );

    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(applyStaged).toHaveBeenCalledWith("manual", true);
    });
  });

  it("renders its own deferred-lock outcome as a toast, without hanging", async () => {
    const tray = createTray();
    const applyStaged = vi.fn(() =>
      Promise.resolve({
        kind: "deferred" as const,
        message: "Another Traycer process is managing the host.",
      }),
    );
    const management = makeManagement({ status: READY_STATUS, applyStaged });
    renderListener(makeHost(tray.bridge, management));

    await waitFor(() => {
      expect(management.getHostControllerStatus).toHaveBeenCalled();
    });

    act(() => {
      tray.emit({ kind: "installUpdate", version: "1.5.0" });
    });
    await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Another Traycer process is managing the host.",
      );
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  // A disabled task the apply left off, or another Windows user's task: a
  // notice (warning / info), never `toast.error`, and no busy dialog.
  it.each([
    [
      "a disabled task",
      HOST_UPDATED_SERVICE_DISABLED_MESSAGE,
      toastWarningMock,
    ],
    [
      "another Windows user's task",
      SERVICE_TASK_NOT_OWNED_MESSAGE,
      toastInfoMock,
    ],
  ] as const)(
    "%s resolved by the tray's update is a notice toast, never toast.error",
    async (_label, message, expectedToast) => {
      const tray = createTray();
      const applyStaged = vi.fn(() =>
        Promise.resolve({ kind: "deferred" as const, message }),
      );
      const management = makeManagement({ status: READY_STATUS, applyStaged });
      renderListener(makeHost(tray.bridge, management));
      await waitFor(() => {
        expect(management.getHostControllerStatus).toHaveBeenCalled();
      });

      act(() => {
        tray.emit({ kind: "installUpdate", version: "1.5.0" });
      });
      await screen.findByTestId("confirm-destructive-dialog");
      fireEvent.click(screen.getByTestId("confirm-action"));

      await waitFor(() => {
        expect(expectedToast).toHaveBeenCalledWith(message);
      });
      expect(toastErrorMock).not.toHaveBeenCalled();
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    },
  );
});
