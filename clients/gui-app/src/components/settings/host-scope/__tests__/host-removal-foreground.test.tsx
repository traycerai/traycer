// The foreground-remove ruling: while THIS machine's host was started in a
// terminal (`applied.admittedAs === "foreground"`), "Remove Traycer"
// (`host-removal.tsx`) must not touch it - the same "this app leaves a
// terminal-started run alone" rule the update surfaces already carry, extended
// to uninstall.
//
// `TraycerUninstallResult` is now `TraycerRemoved | HostMutationDeclined`:
// main resolves `{kind:"declined", message}` for a refusal (nothing is
// removed) rather than rejecting, so a declined uninstall is a NOTICE
// (`toastHostRepairDeclined`), not the error-toast path.
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => null,
  useNavigate: () => vi.fn(),
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type {
  HostLifecyclePending,
  HostLifecycleRunAdmission,
  HostLifecycleSetResult,
  HostLifecycleView,
  HostRemovalState,
  IHostLifecycleHost,
  IHostManagement,
  LocalHostCapability,
  TraycerUninstallResult,
} from "@traycer-clients/shared/platform/runner-host";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { makeInstalledRecord } from "@/components/settings/panels/__tests__/host-overview-test-support";
import { HostRemovalHarness } from "@/components/settings/host-scope/__tests__/host-removal-harness";
import { useRunnerReinstallTraycer } from "@/hooks/runner/use-runner-reinstall-traycer-mutation";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";

const FOREGROUND_REMOVE_SENTENCE =
  "A host you started in a terminal is running; stop it, then remove Traycer.";

const MANAGED_IDLE = { capability: "managed", pending: "none" } as const;

function lifecycleView(
  admittedAs: HostLifecycleRunAdmission | null,
  applied: {
    readonly capability: LocalHostCapability;
    readonly pending: HostLifecyclePending;
  },
): HostLifecycleView {
  return {
    desired: { mode: "background", rev: 1, updatedBy: null, updatedAt: null },
    applied: {
      localHostCapability: applied.capability,
      supervisor: admittedAs === null ? "not-running" : "enforcing",
      admittedAs,
    },
    pending: applied.pending,
  };
}

function buildManagement(
  uninstallTraycer: () => Promise<TraycerUninstallResult>,
): IHostManagement {
  const notImplemented = (name: string) => () =>
    Promise.reject(new Error(`${name} must not run in this test`));
  return {
    getHostControllerStatus: notImplemented("getHostControllerStatus"),
    convergeReady: notImplemented("convergeReady"),
    getRemovalState: () => Promise.resolve({ removedByUser: false }),
    applyStaged: notImplemented("applyStaged"),
    activateInstalled: notImplemented("activateInstalled"),
    installVersion: notImplemented("installVersion"),
    uninstallHost: notImplemented("uninstallHost"),
    restartHost: notImplemented("restartHost"),
    checkTraycerRemoval: () => Promise.resolve({ kind: "stopped" }),
    uninstallTraycer,
    clearRemoval: () => Promise.resolve(),
    getHostLogs: notImplemented("getHostLogs"),
    runDoctor: notImplemented("runDoctor"),
    availableVersions: notImplemented("availableVersions"),
    installedRecord: () => Promise.resolve(null),
    registerService: notImplemented("registerService"),
    deregisterService: notImplemented("deregisterService"),
    registryCheck: notImplemented("registryCheck"),
    freePortAndRestart: (input) =>
      Promise.resolve({ kind: "applied" as const, ...input }),
    runDoctorRepairQueued: () => Promise.resolve({ kind: "applied" as const }),
    freePortAndRestartIfIdle: () =>
      Promise.resolve({
        kind: "dispatched" as const,
        outcome: { kind: "ok" as const, value: null },
      }),
    cliManifest: () => Promise.resolve(null),
    restartHostIfIdle: notImplemented("restartHostIfIdle"),
    restartHostServiceIfHostIdle: notImplemented(
      "restartHostServiceIfHostIdle",
    ),
    runDoctorRepairIfIdle: notImplemented("runDoctorRepairIfIdle"),
    getHostName: () =>
      Promise.resolve({
        systemName: "studio-mac",
        customName: null,
        effectiveName: "Local Host",
      }),
    setHostName: (input) =>
      Promise.resolve({
        systemName: "studio-mac",
        customName: input.customName,
        effectiveName: input.customName ?? "Local Host",
      }),
  };
}

/** The page header's Reinstall, outside the removal's own view. */
function ReinstallButton(): ReactNode {
  const reinstall = useRunnerReinstallTraycer();
  return <button onClick={() => reinstall.mutate()}>Reinstall</button>;
}

function renderDangerZone(options: {
  readonly admittedAs: HostLifecycleRunAdmission | null;
  readonly management: IHostManagement;
}): {
  readonly pushLifecycleView: (view: HostLifecycleView) => void;
  readonly leaveAndReturn: () => void;
} {
  const changeHandlers: Array<(view: HostLifecycleView) => void> = [];
  const hostLifecycle: IHostLifecycleHost = {
    get: () => Promise.resolve(lifecycleView(options.admittedAs, MANAGED_IDLE)),
    set: () =>
      Promise.resolve({
        kind: "applied",
        view: lifecycleView(options.admittedAs, MANAGED_IDLE),
      } satisfies HostLifecycleSetResult),
    onChange: (handler) => {
      changeHandlers.push(handler);
      return { dispose: () => undefined };
    },
    quit: null,
  };
  const runnerHost = createFakeRunnerHost({
    hostLifecycle,
    hostManagement: options.management,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const page = (visit: string) => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRemovalHarness
          key={visit}
          scope={hostScopeFixture({
            host: hostScopeOptionFixture({
              hostId: "host-local",
              name: "Local Host",
              isLocalMachine: true,
            }),
            status: "ready",
            client: null,
          })}
        />
        <ReinstallButton />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(page("first"));
  return {
    leaveAndReturn: () => rerender(page("second")),
    pushLifecycleView: (view) => {
      for (const handler of changeHandlers) handler(view);
    },
  };
}

/** The open dialog's action, once the check has answered that nothing runs. */
async function enabledConfirm(): Promise<HTMLButtonElement> {
  const confirm =
    await screen.findByTestId<HTMLButtonElement>("confirm-action");
  await waitFor(() => {
    expect(confirm.disabled).toBe(false);
  });
  return confirm;
}

function describedText(element: HTMLElement): string | null {
  const describedById = element.getAttribute("aria-describedby");
  if (describedById === null) return null;
  return document.getElementById(describedById)?.textContent ?? null;
}

afterEach(() => {
  cleanup();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.info).mockClear();
  vi.mocked(toast.message).mockClear();
});

describe("Remove Traycer during a foreground host run", () => {
  it("R-a RED: foreground disables Remove Traycer, names the reason, and dispatches nothing on click", async () => {
    const uninstallTraycer = vi.fn(() =>
      Promise.reject(new Error("must not run in this test")),
    );
    renderDangerZone({
      admittedAs: "foreground",
      management: buildManagement(uninstallTraycer),
    });

    const item = await screen.findByTestId("settings-remove-traycer");
    await waitFor(() => {
      expect(item.getAttribute("aria-disabled")).toBe("true");
    });
    // Still in the keyboard's reach, so the reason is read out with it.
    expect(item.textContent).toContain(FOREGROUND_REMOVE_SENTENCE);

    fireEvent.click(item);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(uninstallTraycer).not.toHaveBeenCalled();
  });

  it("R-b RED: a foreground push while the confirm is open disables Confirm with the reason", async () => {
    const uninstallTraycer = vi.fn(() =>
      Promise.reject(new Error("must not run in this test")),
    );
    const { pushLifecycleView } = renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    const confirmAction = await enabledConfirm();

    act(() => {
      pushLifecycleView(lifecycleView("foreground", MANAGED_IDLE));
    });

    await waitFor(() => {
      expect(confirmAction.disabled).toBe(true);
    });
    expect(screen.getByTestId("confirm-blocked-reason").textContent).toBe(
      FOREGROUND_REMOVE_SENTENCE,
    );

    fireEvent.click(confirmAction);
    expect(uninstallTraycer).not.toHaveBeenCalled();
  });

  it("R-c RED: Try again is disabled during a foreground run once removal is incomplete", async () => {
    const uninstallTraycer = vi.fn(() =>
      Promise.resolve({
        kind: "removed",
        removedHost: true,
        deregisteredService: false,
        serviceRegistrationRetained: true,
        serviceWarning: null,
        removedLoginItem: false,
      } satisfies TraycerUninstallResult),
    );
    const { pushLifecycleView } = renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    fireEvent.click(await enabledConfirm());
    await waitFor(() => {
      expect(uninstallTraycer).toHaveBeenCalledOnce();
    });
    const retry = (await screen.findByTestId(
      "settings-retry-uninstall",
    )) as HTMLButtonElement;

    act(() => {
      pushLifecycleView(lifecycleView("foreground", MANAGED_IDLE));
    });

    await waitFor(() => {
      expect(retry.disabled).toBe(true);
    });
    expect(describedText(retry)).toBe(FOREGROUND_REMOVE_SENTENCE);
  });

  it("GREEN: admittedAs null - Remove Traycer is enabled, the confirm opens, and confirming removes it once", async () => {
    const uninstallTraycer = vi.fn(() =>
      Promise.resolve({
        kind: "removed",
        removedHost: true,
        deregisteredService: true,
        serviceRegistrationRetained: false,
        serviceWarning: null,
        removedLoginItem: true,
      } satisfies TraycerUninstallResult),
    );
    renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    const item = await screen.findByTestId("settings-remove-traycer");
    expect(item.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item);
    fireEvent.click(await enabledConfirm());

    await waitFor(() => {
      expect(uninstallTraycer).toHaveBeenCalledOnce();
    });
  });
});

describe("Remove Traycer's declined-uninstall notice", () => {
  it("RED: a foreground-refusal decline shows the notice, not an error toast, and stays on the same row", async () => {
    const FOREGROUND_REFUSAL_MESSAGE =
      "A host you started in a terminal is running, and Traycer leaves it alone. Stop it there to continue.";
    const uninstallTraycer = vi.fn(() =>
      Promise.resolve({
        kind: "declined",
        message: FOREGROUND_REFUSAL_MESSAGE,
      } satisfies TraycerUninstallResult),
    );
    renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    fireEvent.click(await enabledConfirm());

    await waitFor(() => {
      expect(uninstallTraycer).toHaveBeenCalledOnce();
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Remove Traycer didn't run", {
      description: FOREGROUND_REFUSAL_MESSAGE,
    });
    expect(screen.queryByTestId("settings-quit-after-uninstall")).toBeNull();
    expect(screen.queryByTestId("settings-retry-uninstall")).toBeNull();
    expect(screen.getByTestId("settings-remove-traycer")).not.toBeNull();
  });

  it("RED: a lock-busy decline shows the notice, not an error toast, and stays on the same row", async () => {
    const LOCK_BUSY_MESSAGE = "Another Traycer process is managing the host.";
    const uninstallTraycer = vi.fn(() =>
      Promise.resolve({
        kind: "declined",
        message: LOCK_BUSY_MESSAGE,
      } satisfies TraycerUninstallResult),
    );
    renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    fireEvent.click(await enabledConfirm());

    await waitFor(() => {
      expect(uninstallTraycer).toHaveBeenCalledOnce();
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Remove Traycer didn't run", {
      description: LOCK_BUSY_MESSAGE,
    });
    expect(screen.queryByTestId("settings-quit-after-uninstall")).toBeNull();
    expect(screen.queryByTestId("settings-retry-uninstall")).toBeNull();
    expect(screen.getByTestId("settings-remove-traycer")).not.toBeNull();
  });

  it("GREEN control: a genuine rejection still shows the error toast, not the declined notice", async () => {
    const uninstallTraycer = vi.fn(() => Promise.reject(new Error("boom")));
    renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    fireEvent.click(await enabledConfirm());

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    expect(toast.info).not.toHaveBeenCalled();
    const [message, options] = vi.mocked(toast.error).mock.calls[0] ?? [];
    expect(message).toBe("Couldn't remove Traycer's components.");
    expect(
      (options as { readonly description?: unknown } | undefined)?.description,
    ).toBe("boom");
  });

  it("GREEN control: a completed removal renders the removed surface", async () => {
    const uninstallTraycer = vi.fn(() =>
      Promise.resolve({
        kind: "removed",
        removedHost: true,
        deregisteredService: true,
        serviceRegistrationRetained: false,
        serviceWarning: null,
        removedLoginItem: true,
      } satisfies TraycerUninstallResult),
    );
    renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    fireEvent.click(await enabledConfirm());

    expect(
      await screen.findByTestId("settings-quit-after-uninstall"),
    ).toBeTruthy();
  });

  it("keeps an incomplete removal's notice while its retry runs, and after the retry is declined", async () => {
    let decline: () => void = () => undefined;
    const uninstallTraycer = vi
      .fn<() => Promise<TraycerUninstallResult>>()
      .mockResolvedValueOnce({
        kind: "removed",
        removedHost: true,
        deregisteredService: false,
        serviceRegistrationRetained: true,
        serviceWarning: null,
        removedLoginItem: true,
      })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          decline = () => resolve({ kind: "declined", message: "Busy." });
        }),
      );
    renderDangerZone({
      admittedAs: null,
      management: buildManagement(uninstallTraycer),
    });

    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    fireEvent.click(await enabledConfirm());
    fireEvent.click(await screen.findByTestId("settings-retry-uninstall"));
    fireEvent.click(await enabledConfirm());

    await screen.findByTestId("settings-retry-uninstall-spinner");
    expect(screen.getByTestId("settings-retry-uninstall")).toHaveProperty(
      "disabled",
      true,
    );

    decline();
    await waitFor(() => {
      expect(screen.getByTestId("settings-retry-uninstall")).toHaveProperty(
        "disabled",
        false,
      );
    });
    expect(screen.getByText("Traycer removal incomplete")).not.toBeNull();
    expect(uninstallTraycer).toHaveBeenCalledTimes(2);
  });
});

describe("Remove Traycer's finish row when the page opens again", () => {
  it("keeps the finish row after leaving the page, until Reinstall", async () => {
    let saved: HostRemovalState = { removedByUser: false };
    const { leaveAndReturn } = renderDangerZone({
      admittedAs: null,
      management: {
        ...buildManagement(() => {
          saved = { removedByUser: true };
          return Promise.resolve({
            kind: "removed",
            removedHost: true,
            deregisteredService: true,
            serviceRegistrationRetained: false,
            serviceWarning: null,
            removedLoginItem: true,
          });
        }),
        getRemovalState: () => Promise.resolve(saved),
        clearRemoval: () => {
          saved = { removedByUser: false };
          return Promise.resolve();
        },
        convergeReady: () =>
          Promise.resolve({
            kind: "ok",
            value: { running: true, version: "2.0.0" },
          }),
      },
    });
    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    fireEvent.click(await enabledConfirm());
    await screen.findByTestId("settings-quit-after-uninstall");

    leaveAndReturn();

    expect(
      await screen.findByTestId("settings-quit-after-uninstall"),
    ).not.toBeNull();
    expect(screen.queryByTestId("settings-retry-uninstall")).toBeNull();

    fireEvent.click(screen.getByText("Reinstall"));
    await waitFor(() => {
      expect(screen.queryByTestId("settings-quit-after-uninstall")).toBeNull();
    });
  });

  it("offers Remove Traycer, not the finish row, once a terminal installed a host again", async () => {
    const installedRecord = vi.fn(() =>
      Promise.resolve(makeInstalledRecord("2.0.0")),
    );
    renderDangerZone({
      admittedAs: null,
      management: {
        ...buildManagement(() =>
          Promise.reject(new Error("must not run in this test")),
        ),
        getRemovalState: () => Promise.resolve({ removedByUser: true }),
        installedRecord,
      },
    });

    await waitFor(() => {
      expect(installedRecord).toHaveResolvedTimes(1);
    });
    await act(() => Promise.resolve());
    expect(screen.queryByTestId("settings-quit-after-uninstall")).toBeNull();
    expect(screen.getByTestId("settings-remove-traycer")).not.toBeNull();
  });

  it("offers the retry for a removal that was saved as unfinished", async () => {
    renderDangerZone({
      admittedAs: null,
      management: {
        ...buildManagement(() =>
          Promise.reject(new Error("must not run in this test")),
        ),
        getRemovalState: () =>
          Promise.resolve({ removedByUser: true, removalIncomplete: true }),
      },
    });

    expect(
      await screen.findByTestId("settings-retry-uninstall"),
    ).not.toBeNull();
    expect(screen.queryByTestId("settings-quit-after-uninstall")).toBeNull();
  });
});
