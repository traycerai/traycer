import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitForElementToBeRemoved,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "@/../__tests__/create-fake-runner-host";
import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as runnerErrors from "@/lib/runner-error-toast";
import { setMobileApp } from "@/lib/mobile-app";
import type {
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
  DesktopCompatRecoveryPlan,
} from "@/lib/windows/types";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

function makeUpdateSnapshot(input: {
  readonly sequence: number;
  readonly status: DesktopAppUpdateSnapshot["status"];
  readonly currentVersion: string;
  readonly latestVersion: string | null;
}): DesktopAppUpdateSnapshot {
  return {
    sequence: input.sequence,
    status: input.status,
    currentVersion: input.currentVersion,
    allowPrerelease: false,
    latestVersion: input.latestVersion,
    latestCompatibilityEpoch: null,
    downloadProgress: null,
    installBlockedReason: null,
    installGuidance: null,
    installInFlight: false,
    errorMessage: null,
    lastCheckedAt: null,
    lastCheckIntent: null,
  };
}

interface FakeAppUpdatesHarness {
  readonly bridge: DesktopAppUpdatesBridge;
  readonly checkForUpdates: Mock<
    (intent: DesktopAppUpdateCheckIntent) => Promise<DesktopAppUpdateSnapshot>
  >;
  readonly downloadUpdate: Mock<() => Promise<DesktopAppUpdateSnapshot>>;
  readonly installUpdate: Mock<() => Promise<DesktopAppUpdateSnapshot>>;
  readonly downloadCalled: Promise<void>;
  readonly installCalled: Promise<void>;
  readonly emit: (next: DesktopAppUpdateSnapshot) => void;
}

function makeFakeAppUpdatesBridge(
  initial: DesktopAppUpdateSnapshot,
): FakeAppUpdatesHarness {
  let current = initial;
  const listeners = new Set<(snapshot: DesktopAppUpdateSnapshot) => void>();

  const checkForUpdates = vi.fn(
    (_intent: DesktopAppUpdateCheckIntent): Promise<DesktopAppUpdateSnapshot> =>
      Promise.resolve(current),
  );
  const downloadCalled = Promise.withResolvers<void>();
  const installCalled = Promise.withResolvers<void>();
  const downloadUpdate = vi.fn((): Promise<DesktopAppUpdateSnapshot> => {
    downloadCalled.resolve();
    return Promise.resolve(current);
  });
  const installUpdate = vi.fn((): Promise<DesktopAppUpdateSnapshot> => {
    installCalled.resolve();
    return Promise.resolve(current);
  });
  const setAllowPrerelease = vi.fn((): Promise<DesktopAppUpdateChannelChange> =>
    Promise.resolve({ outcome: "changed", snapshot: current }),
  );
  const resolveCompatRecovery = vi.fn((): Promise<DesktopCompatRecoveryPlan> =>
    Promise.resolve({
      route: "manual",
      rcCandidateVersion: null,
      stagedVersion: null,
    }),
  );

  const bridge: DesktopAppUpdatesBridge = {
    getSnapshot: vi.fn((): Promise<DesktopAppUpdateSnapshot> =>
      Promise.resolve(current),
    ),
    checkForUpdates,
    setAllowPrerelease,
    downloadUpdate,
    installUpdate,
    resolveCompatRecovery,
    onChange: (listener) => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  };

  return {
    bridge,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    downloadCalled: downloadCalled.promise,
    installCalled: installCalled.promise,
    emit: (next) => {
      act(() => {
        current = next;
        for (const listener of [...listeners]) {
          listener(next);
        }
      });
    },
  };
}

function makeRunnerHostWithUpdates(
  bridge: DesktopAppUpdatesBridge | null,
): IRunnerHost {
  const base = createFakeRunnerHost({});
  if (bridge === null) return base;
  return Object.assign(base, { appUpdates: bridge });
}

function renderGeneralPanel(runnerHost: IRunnerHost | null): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const content = (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <GeneralSettingsPanel />
      </TooltipProvider>
    </QueryClientProvider>
  );
  if (runnerHost === null) {
    render(content);
    return;
  }
  render(
    <RunnerHostProvider runnerHost={runnerHost}>{content}</RunnerHostProvider>,
  );
}

describe("GeneralSettingsPanel desktop app updates row", () => {
  beforeEach(() => {
    setMobileApp(false);
  });

  afterEach(() => {
    cleanup();
    setMobileApp(false);
    vi.restoreAllMocks();
  });

  it("omits Traycer Desktop row when runnerHost lacks appUpdates bridge or in mobile app shell", () => {
    renderGeneralPanel(makeRunnerHostWithUpdates(null));
    expect(screen.queryByTestId("settings-general-desktop-app")).toBeNull();

    cleanup();
    renderGeneralPanel(null);
    expect(screen.queryByTestId("settings-general-desktop-app")).toBeNull();

    cleanup();
    setMobileApp(true);
    const harness = makeFakeAppUpdatesBridge(
      makeUpdateSnapshot({
        sequence: 0,
        status: "idle",
        currentVersion: "1.9.0",
        latestVersion: null,
      }),
    );
    renderGeneralPanel(makeRunnerHostWithUpdates(harness.bridge));
    expect(screen.queryByTestId("settings-general-desktop-app")).toBeNull();
  });

  it("shows progress inside Check for updates until the check finishes", async () => {
    const harness = makeFakeAppUpdatesBridge(
      makeUpdateSnapshot({
        sequence: 0,
        status: "idle",
        currentVersion: "1.9.0",
        latestVersion: null,
      }),
    );
    renderGeneralPanel(makeRunnerHostWithUpdates(harness.bridge));

    const section = await screen.findByTestId("settings-general-desktop-app");
    expect(
      within(section).queryByRole("heading", { name: "Traycer Desktop" }),
    ).toBeNull();
    expect(within(section).getAllByText("Traycer Desktop")).toHaveLength(1);
    expect(
      section.querySelector('[data-settings-anchor="general-desktop-app"]'),
    ).not.toBeNull();
    expect(await screen.findByText("Version 1.9.0")).not.toBeNull();
    expect(screen.queryByTestId("host-overview-desktop-app-row")).toBeNull();

    const checkButton = screen.getByTestId(
      "settings-general-check-app-updates",
    );
    expect(checkButton.textContent).toContain("Check for updates");
    const started = Promise.withResolvers<DesktopAppUpdateCheckIntent>();
    harness.checkForUpdates.mockImplementationOnce((intent) => {
      started.resolve(intent);
      return harness.bridge.getSnapshot();
    });
    fireEvent.click(checkButton);
    expect(await started.promise).toBe("manual");
    harness.emit(
      makeUpdateSnapshot({
        sequence: 1,
        status: "checking",
        currentVersion: "1.9.0",
        latestVersion: null,
      }),
    );
    const spinner = "settings-general-check-app-updates-spinner";
    expect(
      await screen.findByText("Version 1.9.0 · Checking for updates…"),
    ).not.toBeNull();
    const finished = waitForElementToBeRemoved(
      within(checkButton).getByTestId(spinner),
    );
    expect(checkButton.hasAttribute("disabled")).toBe(true);

    harness.emit(
      makeUpdateSnapshot({
        sequence: 2,
        status: "up-to-date",
        currentVersion: "1.9.0",
        latestVersion: null,
      }),
    );
    expect(
      await screen.findByText("Version 1.9.0 · Up to date"),
    ).not.toBeNull();
    await finished;
    const ready = screen.getByRole("button", { name: "Check for updates" });
    expect(ready.hasAttribute("disabled")).toBe(false);
  });

  it("reports a rejected manual check and releases the button without a snapshot change", async () => {
    const harness = makeFakeAppUpdatesBridge(
      makeUpdateSnapshot({
        sequence: 0,
        status: "idle",
        currentVersion: "1.9.0",
        latestVersion: null,
      }),
    );
    const failure = new Error("Check failed");
    const result = Promise.withResolvers<DesktopAppUpdateSnapshot>();
    harness.checkForUpdates.mockReturnValueOnce(result.promise);
    const toast = vi
      .spyOn(runnerErrors, "toastFromRunnerError")
      .mockImplementation(() => undefined);
    renderGeneralPanel(makeRunnerHostWithUpdates(harness.bridge));
    await screen.findByText("Version 1.9.0");
    const button = screen.getByRole("button", { name: "Check for updates" });
    fireEvent.click(button);
    const spinner = await within(button).findByTestId(
      "settings-general-check-app-updates-spinner",
    );
    expect(button.hasAttribute("disabled")).toBe(true);
    const finished = waitForElementToBeRemoved(spinner);
    result.reject(failure);
    await finished;
    expect(toast).toHaveBeenCalledWith(failure, "Couldn't check for updates.");
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("renders HostOverviewDesktopAppRow active update UI when status is available or ready", async () => {
    const harness = makeFakeAppUpdatesBridge(
      makeUpdateSnapshot({
        sequence: 1,
        status: "available",
        currentVersion: "1.9.0",
        latestVersion: "1.10.0",
      }),
    );
    renderGeneralPanel(makeRunnerHostWithUpdates(harness.bridge));

    const activeRow = await screen.findByTestId(
      "host-overview-desktop-app-row",
    );
    expect(activeRow).not.toBeNull();
    const section = screen.getByTestId("settings-general-desktop-app");
    expect(
      within(section).queryByRole("heading", { name: "Traycer Desktop" }),
    ).toBeNull();
    expect(within(section).getAllByText("Traycer Desktop")).toHaveLength(1);
    expect(
      screen.getByTestId("host-overview-desktop-app-state").textContent,
    ).toContain("v1.10.0 available");
    expect(activeRow.textContent).toContain("This app is on v1.9.0.");
    expect(
      screen.queryByTestId("settings-general-check-app-updates"),
    ).toBeNull();

    fireEvent.click(screen.getByTestId("host-overview-desktop-app-action"));
    await harness.downloadCalled;
    expect(harness.downloadUpdate).toHaveBeenCalledTimes(1);

    harness.emit(
      makeUpdateSnapshot({
        sequence: 2,
        status: "ready",
        currentVersion: "1.9.0",
        latestVersion: "1.10.0",
      }),
    );
    expect(
      screen.getByTestId("host-overview-desktop-app-state").textContent,
    ).toContain("v1.10.0 ready");
    fireEvent.click(within(activeRow).getByRole("button", { name: "Restart" }));
    await harness.installCalled;
    expect(harness.installUpdate).toHaveBeenCalledTimes(1);
  });
});
