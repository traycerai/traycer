import type { ReactElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  type RenderResult,
  screen,
  waitFor,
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
import { TooltipProvider } from "@/components/ui/tooltip";
import { HostOverviewAnswerCard } from "@/components/settings/panels/host-overview-updates";
import {
  describeCliFloorRemedy,
  type CliFloorRemedy,
} from "@/components/settings/panels/host-overview-cli-floor-remedy";
import type { HostOverviewUpdatesSummary } from "@/components/settings/panels/host-overview-updates-state";
import type {
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
  DesktopCompatRecoveryPlan,
} from "@/lib/windows/types";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

const requestInstallMock = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const clipboardWriteText = vi.fn(() => Promise.resolve());
vi.mock("@/lib/app-update/request-app-update-install", () => ({
  requestAppUpdateInstall: requestInstallMock,
}));

const SNAPSHOT: DesktopAppUpdateSnapshot = {
  sequence: 1,
  status: "available",
  currentVersion: "1.2.0",
  allowPrerelease: false,
  latestVersion: "1.3.0",
  latestCompatibilityEpoch: 1,
  downloadProgress: null,
  installBlockedReason: null,
  installGuidance: null,
  installInFlight: false,
  errorMessage: null,
  lastCheckedAt: "2026-09-06T00:00:00Z",
  lastCheckIntent: "automatic",
};

class FakeDesktopBridge implements DesktopAppUpdatesBridge {
  readonly downloadUpdate = vi.fn(() => Promise.resolve(SNAPSHOT));
  readonly installUpdate = vi.fn(() => Promise.resolve(SNAPSHOT));
  readonly checkForUpdates = vi.fn((_intent: DesktopAppUpdateCheckIntent) =>
    Promise.resolve(SNAPSHOT),
  );

  // Mount reads main through this spy. The first rendered snapshot can
  // still be a placeholder. Verify the read before asserting no check.
  readonly getSnapshot: Mock<() => Promise<DesktopAppUpdateSnapshot>>;

  constructor(snapshot: DesktopAppUpdateSnapshot) {
    this.getSnapshot = vi.fn(() => Promise.resolve(snapshot));
  }

  setAllowPrerelease(
    _allowPrerelease: boolean,
  ): Promise<DesktopAppUpdateChannelChange> {
    return Promise.resolve({ outcome: "unchanged", snapshot: SNAPSHOT });
  }

  resolveCompatRecovery(_request: {
    readonly minimumEpoch: number;
    readonly hostAllowsRcRecovery: boolean;
  }): Promise<DesktopCompatRecoveryPlan> {
    return Promise.resolve({
      route: "manual",
      rcCandidateVersion: null,
      stagedVersion: null,
    });
  }

  onChange(_handler: (snapshot: DesktopAppUpdateSnapshot) => void): {
    dispose(): void;
  } {
    return { dispose: () => undefined };
  }
}

function summary(remedy: CliFloorRemedy): HostOverviewUpdatesSummary {
  return {
    hostName: "build-host",
    description: remedy.sentence,
    answerKind: "available",
    attemptFailureDescription: null,
    checkFailureDescription: null,
    remedy,
    checking: false,
    updatableVersion: null,
    installing: false,
    busy: false,
    writable: true,
    onCheck: vi.fn(),
    onUpdateLatest: vi.fn(),
    onRetryAttempt: null,
  };
}

function regionElement(
  remedy: CliFloorRemedy,
  bridge: DesktopAppUpdatesBridge | null,
): ReactElement {
  return (
    <TooltipProvider>
      <HostOverviewAnswerCard
        version="1.2.0"
        answer={{
          summary: summary(remedy),
          degrade: null,
          desktopBridge: bridge,
          onInstallationHelp: vi.fn(),
          foregroundUpdateLine: null,
        }}
        inFlight={false}
      />
    </TooltipProvider>
  );
}

function renderRegion(
  remedy: CliFloorRemedy,
  bridge: DesktopAppUpdatesBridge | null,
): RenderResult {
  return render(regionElement(remedy, bridge));
}

function manualRemedy(binaryPath: string): CliFloorRemedy {
  return describeCliFloorRemedy({
    isLocalMachine: false,
    platform: "darwin-arm64",
    cliSource: "manual",
    cliBinaryPath: binaryPath,
    cliVersion: "1.2.0",
    requiredCliVersion: "1.3.0",
    needsNewerApp: false,
    desktopUpdate: null,
    hostName: "build-host",
  });
}

afterEach(() => {
  cleanup();
  requestInstallMock.mockClear();
  clipboardWriteText.mockClear();
  useDesktopDialogStore.getState().close();
});

describe("HostOverviewAnswerCard CLI floor remedy", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWriteText },
    });
  });

  it("renders the remedy sentence in the card's answer line and copies the recorded path command", () => {
    const remedy = manualRemedy("/home/u/.local/bin/traycer");
    renderRegion(remedy, null);

    expect(screen.getByTestId("host-overview-updates").textContent).toBe(
      remedy.sentence,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(clipboardWriteText).toHaveBeenCalledWith(
      "'/home/u/.local/bin/traycer' cli upgrade",
    );
  });

  it("copies the bare command when the recorded path is unavailable", () => {
    const remedy = manualRemedy("");
    renderRegion(remedy, null);

    fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(clipboardWriteText).toHaveBeenCalledWith("traycer cli upgrade");
  });

  it("copies Windows Desktop fallback commands and renders PowerShell guidance", () => {
    const binaryPath =
      "C:\\Users\\x\\AppData\\Local\\Traycer\\cli\\traycer.exe";
    const remedy = describeCliFloorRemedy({
      isLocalMachine: true,
      platform: "win32-x64",
      cliSource: "desktop",
      cliBinaryPath: binaryPath,
      cliVersion: "1.2.0",
      requiredCliVersion: "1.3.0",
      needsNewerApp: false,
      desktopUpdate: {
        ...SNAPSHOT,
        latestVersion: "1.2.0",
      },
      hostName: "build-host",
    });
    renderRegion(remedy, null);

    expect(screen.getByTestId("host-overview-updates").textContent).toBe(
      remedy.sentence,
    );
    expect(screen.getByTestId("host-overview-updates").textContent).toContain(
      "PowerShell window outside Traycer on that computer",
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy commands" }));
    expect(clipboardWriteText).toHaveBeenCalledWith(
      "& 'C:\\Users\\x\\AppData\\Local\\Traycer\\cli\\traycer.exe' cli upgrade\n& 'C:\\Users\\x\\AppData\\Local\\Traycer\\cli\\traycer.exe' host restart",
    );
    expect(requestInstallMock).not.toHaveBeenCalled();
  });

  it("downloads an available Desktop update and never installs directly", () => {
    const bridge = new FakeDesktopBridge(SNAPSHOT);
    const remedy = describeCliFloorRemedy({
      isLocalMachine: true,
      platform: "darwin-arm64",
      cliSource: "desktop",
      cliBinaryPath: null,
      cliVersion: "1.2.0",
      requiredCliVersion: "1.3.0",
      needsNewerApp: false,
      desktopUpdate: SNAPSHOT,
      hostName: "build-host",
    });
    renderRegion(remedy, bridge);

    fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    // Keep checking the forbidden routes when a mutation also misses download.
    expect.soft(bridge.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(requestInstallMock).not.toHaveBeenCalled();
    expect(bridge.installUpdate).not.toHaveBeenCalled();
  });

  it("honors blocked and in-flight Desktop states as disabled, with no install route", () => {
    for (const desktopUpdate of [
      {
        ...SNAPSHOT,
        status: "ready" as const,
        installBlockedReason: "Not in Applications",
      },
      { ...SNAPSHOT, status: "ready" as const, installInFlight: true },
    ]) {
      const bridge = new FakeDesktopBridge(SNAPSHOT);
      const remedy = describeCliFloorRemedy({
        isLocalMachine: true,
        platform: "darwin-arm64",
        cliSource: "desktop",
        cliBinaryPath: null,
        cliVersion: "1.2.0",
        requiredCliVersion: "1.3.0",
        needsNewerApp: false,
        desktopUpdate,
        hostName: "build-host",
      });
      renderRegion(remedy, bridge);
      const button = screen.getByRole("button", { name: "Restart to update" });
      // A broken disabled state must also reach the no-install assertions.
      expect.soft(button.hasAttribute("disabled")).toBe(true);
      fireEvent.click(button);
      expect(requestInstallMock).not.toHaveBeenCalled();
      expect(bridge.installUpdate).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("opens the manual Desktop guidance dialog for a ready update", () => {
    const bridge = new FakeDesktopBridge(SNAPSHOT);
    const remedy = describeCliFloorRemedy({
      isLocalMachine: true,
      platform: "linux-x64",
      cliSource: "desktop",
      cliBinaryPath: null,
      cliVersion: "1.2.0",
      requiredCliVersion: "1.3.0",
      needsNewerApp: false,
      desktopUpdate: {
        ...SNAPSHOT,
        status: "ready",
        installGuidance: {
          summary: "Use the package manager",
          steps: ["Install the downloaded package"],
          command: "sudo dpkg -i traycer.deb",
          releaseUrl: "https://example.invalid/release",
        },
      },
      hostName: "build-host",
    });
    renderRegion(remedy, bridge);

    fireEvent.click(screen.getByRole("button", { name: "Finish update" }));
    // A missing dialog must not hide a forbidden install in the same click.
    expect
      .soft(useDesktopDialogStore.getState().activeDialog)
      .toBe("install-guidance");
    expect(requestInstallMock).not.toHaveBeenCalled();
  });

  it("routes a ready Desktop update through the shared install request door", () => {
    const bridge = new FakeDesktopBridge(SNAPSHOT);
    const remedy = describeCliFloorRemedy({
      isLocalMachine: true,
      platform: "darwin-arm64",
      cliSource: "desktop",
      cliBinaryPath: null,
      cliVersion: "1.2.0",
      requiredCliVersion: "1.3.0",
      needsNewerApp: false,
      desktopUpdate: { ...SNAPSHOT, status: "ready" },
      hostName: "build-host",
    });
    renderRegion(remedy, bridge);

    fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
    // Retain the direct-install negative when the shared call is also missing.
    expect.soft(requestInstallMock).toHaveBeenCalledWith(bridge);
    // Direct install would bypass cross-window protection.
    expect(bridge.installUpdate).not.toHaveBeenCalled();
  });

  it("shows manual retry and help for Desktop failures without automatic checks", async () => {
    const failures = [
      {
        status: "error" as const,
        errorMessage: "Updater failed",
        sentence: "Updater failed",
      },
      {
        status: "unavailable" as const,
        errorMessage: null,
        sentence: "Traycer Desktop couldn't check for updates.",
      },
    ] as const;
    for (const failure of failures) {
      const bridge = new FakeDesktopBridge(SNAPSHOT);
      const remedy = describeCliFloorRemedy({
        isLocalMachine: true,
        platform: "darwin-arm64",
        cliSource: "desktop",
        cliBinaryPath: null,
        cliVersion: "1.2.0",
        requiredCliVersion: "1.3.0",
        needsNewerApp: false,
        desktopUpdate: {
          ...SNAPSHOT,
          status: failure.status,
          errorMessage: failure.errorMessage,
        },
        hostName: "build-host",
      });
      const rendered = renderRegion(remedy, bridge);

      expect(screen.getByTestId("host-overview-updates").textContent).toBe(
        failure.sentence,
      );
      screen.getByRole("button", { name: "Check again" });
      screen.getByRole("button", { name: "Show installation help" });
      await waitFor(() =>
        expect(bridge.checkForUpdates).not.toHaveBeenCalled(),
      );
      // A failure must wait for manual retry even across rerenders.
      rendered.rerender(
        regionElement(
          describeCliFloorRemedy({
            isLocalMachine: true,
            platform: "darwin-arm64",
            cliSource: "desktop",
            cliBinaryPath: null,
            cliVersion: "1.2.0",
            requiredCliVersion: "1.3.0",
            needsNewerApp: false,
            desktopUpdate: { ...SNAPSHOT, status: "checking" },
            hostName: "build-host",
          }),
          bridge,
        ),
      );
      rendered.rerender(regionElement(remedy, bridge));
      await waitFor(() =>
        expect(bridge.checkForUpdates).not.toHaveBeenCalled(),
      );

      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1);
      expect(bridge.checkForUpdates).toHaveBeenCalledWith("manual");
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      expect(bridge.checkForUpdates).toHaveBeenCalledTimes(2);
      cleanup();
    }
  });

  it("checks a never-asked updater once, with automatic intent, and does not create an effect retry loop", async () => {
    // Mount checks require idle, no lastCheckedAt and no install in flight.
    const bridge = new FakeDesktopBridge({
      ...SNAPSHOT,
      status: "idle",
      latestVersion: null,
      lastCheckedAt: null,
      lastCheckIntent: null,
    });
    const remedy = describeCliFloorRemedy({
      isLocalMachine: true,
      platform: "darwin-arm64",
      cliSource: "desktop",
      cliBinaryPath: null,
      cliVersion: "1.2.0",
      requiredCliVersion: "1.3.0",
      needsNewerApp: false,
      desktopUpdate: { ...SNAPSHOT, status: "idle" },
      hostName: "build-host",
    });
    const rendered = renderRegion(remedy, bridge);

    await waitFor(() =>
      expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1),
    );
    // A manual check would publish changes and toasts across the app.
    // Reserve that intent for the button.
    expect(bridge.checkForUpdates).toHaveBeenCalledWith("automatic");
    rendered.rerender(
      regionElement(
        describeCliFloorRemedy({
          isLocalMachine: true,
          platform: "darwin-arm64",
          cliSource: "desktop",
          cliBinaryPath: null,
          cliVersion: "1.2.0",
          requiredCliVersion: "1.3.0",
          needsNewerApp: false,
          desktopUpdate: { ...SNAPSHOT, status: "checking" },
          hostName: "build-host",
        }),
        bridge,
      ),
    );
    await waitFor(() =>
      expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1),
    );
    // A failed automatic check publishes nothing. Returning from checking
    // restores the bridge with idle and no timestamp, so the once-per-mount
    // guard must prevent a retry loop.
    rendered.rerender(regionElement(remedy, bridge));
    await waitFor(() => expect(bridge.getSnapshot).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("decides from the bridge's own snapshot: an idle REMEDY over an updater main has already checked fires nothing on mount, and the button stays the manual route", async () => {
    // An idle placeholder can hide a completed check in main.
    const bridge = new FakeDesktopBridge({
      ...SNAPSHOT,
      status: "idle",
      lastCheckedAt: "2026-09-06T00:00:00Z",
      lastCheckIntent: "automatic",
    });
    const remedy = describeCliFloorRemedy({
      isLocalMachine: true,
      platform: "darwin-arm64",
      cliSource: "desktop",
      cliBinaryPath: null,
      cliVersion: "1.2.0",
      requiredCliVersion: "1.3.0",
      needsNewerApp: false,
      desktopUpdate: { ...SNAPSHOT, status: "idle", lastCheckedAt: null },
      hostName: "build-host",
    });
    renderRegion(remedy, bridge);

    // Keep the button available if a failed automatic check leaves idle.
    const button = await screen.findByRole("button", {
      name: "Check for updates",
    });
    // Wait for the bridge read to settle before asserting no check.
    await waitFor(() => expect(bridge.getSnapshot).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(bridge.checkForUpdates).not.toHaveBeenCalled();

    fireEvent.click(button);
    expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(bridge.checkForUpdates).toHaveBeenCalledWith("manual");
  });
});
