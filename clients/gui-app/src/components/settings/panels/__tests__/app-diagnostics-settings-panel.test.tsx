import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertSettingsSearchTargets } from "@/components/settings/__tests__/settings-search-targets";
import { AppDiagnosticsSettingsPanel } from "@/components/settings/panels/app-diagnostics-settings-panel";
import {
  chooseLogLevelOption,
  clearRunnerHostBridges,
  defaultSnapshot,
  installCustomLogLevelsBridge,
  installHeapSnapshotBridge,
  installHeldLogLevelsBridge,
  installJsHeapBridge,
  installLogLevelsBridge,
  makeHost,
  makeSupportBridge,
  openLogLevelSelect,
  readySupportSnapshot,
} from "@/components/settings/panels/__tests__/diagnostics-test-support";
import type {
  DesktopSupportBridge,
  DesktopSupportLogTailResult,
  DesktopSupportLogTarget,
  DesktopSupportSnapshot,
} from "@/lib/windows/types";
import type { DesktopJsHeapBreakdown } from "@/lib/resources/desktop-app-resource-usage";
import { formatMemoryBytes } from "@/lib/resources/format-resource-usage";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
  },
}));

/**
 * Application -> Diagnostics: the app's own log verbosity, log tail and heap.
 *
 * No host scope anywhere in this file, and that absence is the point. The three
 * surfaces here used to render on the host-scoped page, where every one of them
 * was drawn once per host in the account while describing a single window. The
 * pin that keeps that from coming back is the panel's own shape — it takes no
 * scope, mocks no `useHostScope`, and stands up no `HostClient`. If any of that
 * becomes necessary to render this page, something host-varying has moved back
 * onto it.
 */
function expectAppLogDetailWithoutHostCapture(): void {
  expect(screen.getByRole("heading", { name: "Log detail" })).toBeTruthy();
  expect(screen.queryByTestId("diagnostics-verbosity-guidance")).toBeNull();
  expect(screen.queryByTestId("diagnostics-capture-steps")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "How to capture a problem" }),
  ).toBeNull();
}

function renderPanel(host: IRunnerHost): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={host}>
        <AppDiagnosticsSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

describe("<AppDiagnosticsSettingsPanel />", () => {
  const writeTextMock = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    setMobileApp(false);
    clearRunnerHostBridges();
    writeTextMock.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });
  });

  afterEach(() => {
    cleanup();
    clearRunnerHostBridges();
    setMobileApp(false);
  });

  it("renders the app's three surfaces: the App log level row, Memory, and the Desktop Log entry", async () => {
    installLogLevelsBridge(defaultSnapshot());
    installHeapSnapshotBridge(() => Promise.resolve(null));
    renderPanel(makeHost(makeSupportBridge({})));

    expect(
      await screen.findByTestId("settings-log-level-desktop"),
    ).toBeTruthy();
    expect(screen.getByText("App log level")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Memory" })).toBeTruthy();
    expect(
      screen.getByTestId("diagnostics-capture-heap-snapshot"),
    ).toBeTruthy();
    expect(await screen.findByText("Desktop Log")).toBeTruthy();
    expectAppLogDetailWithoutHostCapture();
  });

  it("carries no host-scoped rows or logs, whatever the bridges return", async () => {
    // The whole reason this page exists. `readySupportSnapshot` includes the
    // `host` entry the real bridge always returns, so this asserts the page
    // FILTERS to its own log rather than simply having nothing else to show.
    installLogLevelsBridge(defaultSnapshot());
    renderPanel(makeHost(makeSupportBridge({})));

    expect(await screen.findByText("Desktop Log")).toBeTruthy();
    expect(screen.queryByTestId("settings-log-level-cli")).toBeNull();
    expect(screen.queryByTestId("settings-log-level-host")).toBeNull();
    expect(screen.queryByText("CLI log level")).toBeNull();
    expect(screen.queryByText("Host log level")).toBeNull();
    expect(screen.queryByText("Host Log")).toBeNull();
    expect(screen.queryByTestId("diagnostics-log-entry-host")).toBeNull();
  });

  it("states each unavailable surface independently when both bridges are absent", () => {
    renderPanel(makeHost(null));

    expectAppLogDetailWithoutHostCapture();
    expect(
      screen.getByText(
        "Log level controls are only available on the desktop app.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("settings-log-level-desktop")).toBeNull();

    expect(screen.getByRole("heading", { name: "Memory" })).toBeTruthy();
    expect(
      screen.getByText(
        "Memory snapshots are only available on the desktop app.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("diagnostics-capture-heap-snapshot"),
    ).toBeNull();

    expect(
      screen.getByRole("heading", { name: "Recent logs · Last 100 lines" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Recent logs are only available on the desktop app."),
    ).toBeTruthy();
    expect(screen.queryByTestId("diagnostics-log-toggle-desktop")).toBeNull();
  });

  it("keeps Recent logs usable when only the log-levels bridge is absent", async () => {
    renderPanel(makeHost(makeSupportBridge({})));

    expect(
      screen.getByText(
        "Log level controls are only available on the desktop app.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("settings-log-level-desktop")).toBeNull();

    expect(await screen.findByText("Desktop Log")).toBeTruthy();
    expect(
      screen.queryByText("Recent logs are only available on the desktop app."),
    ).toBeNull();
  });

  it("keeps Log detail usable when only the support bridge is absent", async () => {
    installLogLevelsBridge(defaultSnapshot());
    renderPanel(makeHost(null));

    expect(
      await screen.findByTestId("settings-log-level-desktop"),
    ).toBeTruthy();
    expect(
      screen.getByText("Recent logs are only available on the desktop app."),
    ).toBeTruthy();
  });

  it("says on the website, in one sentence, that diagnostics are on desktop", () => {
    setWebApp(true);
    try {
      renderPanel(makeHost(null));

      expect(
        screen.getByTestId("app-diagnostics-unavailable").textContent,
      ).toBe("App diagnostics are available on the desktop app.");
      expect(screen.queryByRole("heading", { name: "Memory" })).toBeNull();
    } finally {
      setWebApp(false);
    }
  });

  describe("installed mobile app", () => {
    const DESKTOP_ONLY = [
      "Log level controls are only available on the desktop app.",
      "Memory snapshots are only available on the desktop app.",
      "Recent logs are only available on the desktop app.",
    ] as const;

    beforeEach(() => {
      setMobileApp(true);
    });

    it("shows one explanation and no groups when no bridge is present", () => {
      renderPanel(makeHost(null));

      expect(
        screen.getByTestId("app-diagnostics-unavailable").textContent,
      ).toBe("App diagnostics are available on the desktop app.");
      expect(
        screen.getAllByText(
          "App diagnostics are available on the desktop app.",
        ),
      ).toHaveLength(1);
      expect(screen.queryByRole("heading", { name: "Log detail" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Memory" })).toBeNull();
      expect(screen.queryByRole("heading", { name: /Recent logs/ })).toBeNull();
      for (const sentence of DESKTOP_ONLY) {
        expect(screen.queryByText(sentence)).toBeNull();
      }
    });

    it("shows Desktop Log when only the support bridge is present", async () => {
      renderPanel(makeHost(makeSupportBridge({})));

      expect(await screen.findByText("Desktop Log")).toBeTruthy();
      expect(
        screen.queryByText(
          "Log level controls are only available on the desktop app.",
        ),
      ).toBeNull();
      expect(screen.queryByRole("heading", { name: "Memory" })).toBeNull();
    });

    it("shows the App log level row when only the log-levels bridge is present", async () => {
      installLogLevelsBridge(defaultSnapshot());
      renderPanel(makeHost(null));

      expect(
        await screen.findByTestId("settings-log-level-desktop"),
      ).toBeTruthy();
      expect(screen.getByText("App log level")).toBeTruthy();
      expect(
        screen.queryByText(
          "Recent logs are only available on the desktop app.",
        ),
      ).toBeNull();
      expect(screen.queryByRole("heading", { name: "Memory" })).toBeNull();
    });

    it("shows Memory's capture control when only a heap bridge is present", () => {
      installHeapSnapshotBridge(() => Promise.resolve(null));
      renderPanel(makeHost(null));

      expect(
        screen.getByTestId("diagnostics-capture-heap-snapshot"),
      ).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Log detail" })).toBeNull();
      expect(screen.queryByRole("heading", { name: /Recent logs/ })).toBeNull();
      expect(
        screen.queryByText(
          "Log level controls are only available on the desktop app.",
        ),
      ).toBeNull();
      expect(
        screen.queryByText(
          "Recent logs are only available on the desktop app.",
        ),
      ).toBeNull();
    });
  });

  it("loads the log tail, copies it, and reveals the file", async () => {
    installLogLevelsBridge(defaultSnapshot());
    const revealLog = vi.fn((target: DesktopSupportLogTarget) =>
      Promise.resolve({ target, path: `/tmp/${target}.log` }),
    );
    const tailLog = vi.fn(
      (input: {
        readonly target: DesktopSupportLogTarget;
        readonly tailLines: number;
      }) =>
        Promise.resolve<DesktopSupportLogTailResult>({
          target: input.target,
          path: `/tmp/${input.target}.log`,
          lines: ["alpha", "beta"],
          truncated: false,
        }),
    );
    renderPanel(makeHost(makeSupportBridge({ revealLog, tailLog })));

    expect(
      await screen.findByRole("heading", {
        name: "Recent logs · Last 100 lines",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Desktop Log")).toBeTruthy();
    const logList = screen.getByTestId("diagnostics-log-list");
    expect(logList.className).toContain("min-h-0");
    expect(logList.className).toContain("max-h-full");
    expect(logList.className).toContain("overflow-y-auto");
    expect(logList.className).not.toContain("flex-1");

    // Copy is only present while expanded.
    expect(
      screen.queryByRole("button", { name: "Copy Desktop Log log" }),
    ).toBeNull();

    fireEvent.click(screen.getByTestId("diagnostics-log-toggle-desktop"));

    const output = await screen.findByTestId("diagnostics-log-output-desktop");
    await waitFor(() => {
      expect(output.textContent).toContain("alpha");
      expect(output.textContent).toContain("beta");
    });
    expect(tailLog).toHaveBeenCalledWith({ target: "desktop", tailLines: 100 });
    // Only the app's own log was ever tailed - the snapshot's `host` entry is
    // not this page's to read.
    expect(
      tailLog.mock.calls.filter((call) => call[0].target !== "desktop"),
    ).toHaveLength(0);

    fireEvent.click(
      screen.getByRole("button", { name: "Copy Desktop Log log" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("alpha\nbeta");
    });

    const entryRoot = screen.getByTestId("diagnostics-log-entry-desktop");
    fireEvent.click(within(entryRoot).getByRole("button", { name: "Reveal" }));
    await waitFor(() => {
      expect(revealLog).toHaveBeenCalledWith("desktop");
    });
  });

  it("says so rather than rendering an empty card when the snapshot has no app log", async () => {
    installLogLevelsBridge(defaultSnapshot());
    const snapshot: DesktopSupportSnapshot = {
      ...readySupportSnapshot(),
      logs: [{ target: "host", label: "Host Log", path: "/tmp/host.log" }],
    };
    const support: DesktopSupportBridge = makeSupportBridge({
      getSnapshot: () => Promise.resolve(snapshot),
    });
    renderPanel(makeHost(support));

    expect(await screen.findByText("No app log file found.")).toBeTruthy();
    expect(screen.queryByText("Host Log")).toBeNull();
  });

  it("shows the loading state, then the failure state, for the snapshot read", async () => {
    installLogLevelsBridge(defaultSnapshot());
    renderPanel(
      makeHost(
        makeSupportBridge({
          getSnapshot: () => Promise.reject(new Error("boom")),
        }),
      ),
    );

    expect(screen.getByText("Loading logs…")).toBeTruthy();
    expect(await screen.findByText("Couldn't load log details.")).toBeTruthy();
  });

  it("shows the reminder after raising the app level, then resets it to Info", async () => {
    const { setMock } = installLogLevelsBridge(defaultSnapshot());
    renderPanel(makeHost(null));

    await screen.findByTestId("settings-log-level-desktop");
    expect(screen.queryByTestId("diagnostics-log-detail-reminder")).toBeNull();

    await openLogLevelSelect("desktop");
    await chooseLogLevelOption("Debug");

    await waitFor(() => {
      expect(setMock).toHaveBeenCalledWith("desktop", "debug");
    });
    expect(
      await screen.findByTestId("diagnostics-log-detail-reminder"),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("diagnostics-reset-log-levels"));

    await waitFor(() => {
      expect(setMock).toHaveBeenCalledWith("desktop", "info");
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("diagnostics-log-detail-reminder"),
      ).toBeNull();
    });
  });

  it("disables the select while Reset all to Info is in flight", async () => {
    const held = installHeldLogLevelsBridge({
      desktopLogLevel: "debug",
      cliLogLevel: "info",
      hostLogLevel: "info",
    });
    renderPanel(makeHost(null));

    expect(
      await screen.findByTestId("diagnostics-log-detail-reminder"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        screen
          .getByTestId("settings-log-level-desktop")
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    fireEvent.click(screen.getByTestId("diagnostics-reset-log-levels"));

    await waitFor(() => {
      expect(held.setMock).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByTestId("settings-log-level-desktop").hasAttribute("disabled"),
    ).toBe(true);

    held.flushNextSet();

    await waitFor(() => {
      expect(
        screen
          .getByTestId("settings-log-level-desktop")
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(screen.queryByTestId("diagnostics-log-detail-reminder")).toBeNull();
  });

  it("restores focus to the log-detail wrapper when Reset all removes the reminder", async () => {
    // When the reminder (and its Reset button) unmounts, focus must move to
    // the tabIndex=-1 content wrapper - not drop to <body>.
    const { setMock } = installLogLevelsBridge({
      desktopLogLevel: "debug",
      cliLogLevel: "info",
      hostLogLevel: "info",
    });
    renderPanel(makeHost(null));

    const resetButton = await screen.findByTestId(
      "diagnostics-reset-log-levels",
    );
    resetButton.focus();
    expect(document.activeElement).toBe(resetButton);

    fireEvent.click(resetButton);

    await waitFor(() => {
      expect(setMock).toHaveBeenCalledWith("desktop", "info");
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("diagnostics-log-detail-reminder"),
      ).toBeNull();
    });

    const focusTarget = screen
      .getByTestId("settings-log-level-desktop")
      .closest("[tabindex='-1']");
    expect(focusTarget instanceof HTMLElement).toBe(true);
    expect(document.activeElement).toBe(focusTarget);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("does not add an aggregate toast when the only elevated scope fails to reset", async () => {
    // With one control, the transport's own toast already said it - a second
    // line would double-report a single failure.
    const setMock = vi.fn(() =>
      Promise.reject(new Error("desktop set failed")),
    );
    installCustomLogLevelsBridge({
      get: vi.fn(() =>
        Promise.resolve({
          desktopLogLevel: "debug" as const,
          cliLogLevel: "info" as const,
          hostLogLevel: "info" as const,
        }),
      ),
      set: setMock,
    });

    vi.mocked(toast.error).mockClear();
    renderPanel(makeHost(null));

    fireEvent.click(await screen.findByTestId("diagnostics-reset-log-levels"));

    await waitFor(() => {
      expect(setMock).toHaveBeenCalledWith("desktop", "info");
    });
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't update log level",
        expect.objectContaining({ description: "desktop set failed" }),
      );
    });
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringContaining("Couldn't reset"),
    );
  });

  it("captures a heap snapshot and offers its path for copying", async () => {
    installLogLevelsBridge(defaultSnapshot());
    const takeHeapSnapshot = vi.fn(() =>
      Promise.resolve<string | null>("/tmp/heap-1.heapsnapshot"),
    );
    installHeapSnapshotBridge(takeHeapSnapshot);
    renderPanel(makeHost(makeSupportBridge({})));

    const button = await screen.findByTestId(
      "diagnostics-capture-heap-snapshot",
    );
    expect(screen.queryByTestId("diagnostics-heap-snapshot-path")).toBeNull();
    fireEvent.click(button);

    await waitFor(() => {
      expect(takeHeapSnapshot).toHaveBeenCalled();
    });
    const path = await screen.findByTestId("diagnostics-heap-snapshot-path");
    expect(path.textContent).toBe("/tmp/heap-1.heapsnapshot");
  });

  it("renders the Measure JS heaps button without a heap-snapshot bridge", async () => {
    installLogLevelsBridge(defaultSnapshot());
    installJsHeapBridge(() => Promise.resolve(null));
    renderPanel(makeHost(makeSupportBridge({})));

    await screen.findByRole("heading", { name: "Memory" });
    expect(
      screen.getByRole("button", { name: "Measure JS heaps" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Capture heap snapshot" }),
    ).toBeNull();
    expect(
      screen.queryByText(
        "Memory snapshots are only available on the desktop app.",
      ),
    ).toBeNull();
  });

  it("does not render the Measure JS heaps button when the bridge is not installed", async () => {
    installLogLevelsBridge(defaultSnapshot());
    installHeapSnapshotBridge(() => Promise.resolve(null));
    renderPanel(makeHost(makeSupportBridge({})));

    await screen.findByRole("heading", { name: "Memory" });
    expect(
      screen.queryByRole("button", { name: "Measure JS heaps" }),
    ).toBeNull();
  });

  it("measures JS heaps and renders a labeled breakdown table with a totals footer", async () => {
    installLogLevelsBridge(defaultSnapshot());
    installHeapSnapshotBridge(() => Promise.resolve(null));
    const breakdown: DesktopJsHeapBreakdown = {
      capturedAt: 1_700_000_000_000,
      workingSetBytes: 300 * 1024 * 1024,
      isolates: [
        {
          kind: "page",
          url: "app://renderer/index.html",
          usedBytes: 40 * 1024 * 1024,
          totalBytes: 60 * 1024 * 1024,
          embedderBytes: null,
          backingStorageBytes: null,
        },
        {
          kind: "worker",
          url: "app://renderer/assets/epic-runtime-worker-entry-BKyjY2bC.js",
          usedBytes: 10 * 1024 * 1024,
          totalBytes: 15 * 1024 * 1024,
          embedderBytes: null,
          backingStorageBytes: null,
        },
        {
          kind: "worker",
          url: "app://renderer/assets/worker-DMI2JaPh.js",
          usedBytes: 5 * 1024 * 1024,
          totalBytes: 8 * 1024 * 1024,
          embedderBytes: null,
          backingStorageBytes: null,
        },
      ],
    };
    const measureJsHeaps = vi.fn(() =>
      Promise.resolve<DesktopJsHeapBreakdown | null>(breakdown),
    );
    installJsHeapBridge(measureJsHeaps);
    renderPanel(makeHost(makeSupportBridge({})));

    const button = await screen.findByRole("button", {
      name: "Measure JS heaps",
    });
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(button);

    await waitFor(() => {
      expect(measureJsHeaps).toHaveBeenCalled();
    });

    const table = await screen.findByRole("table");
    expect(within(table).getByText("This window")).toBeTruthy();
    expect(within(table).getByText("Task runtime worker")).toBeTruthy();
    expect(within(table).getByText("Diff highlighter worker")).toBeTruthy();

    const usedTotal = breakdown.isolates.reduce(
      (sum, isolate) => sum + isolate.usedBytes,
      0,
    );
    const committedTotal = breakdown.isolates.reduce(
      (sum, isolate) => sum + isolate.totalBytes,
      0,
    );
    expect(
      within(table).getByText(
        (_content, element) =>
          element?.textContent ===
          `3 isolates · process working set ${formatMemoryBytes(300 * 1024 * 1024)}`,
      ),
    ).toBeTruthy();
    expect(within(table).getByText(formatMemoryBytes(usedTotal))).toBeTruthy();
    expect(
      within(table).getByText(formatMemoryBytes(committedTotal)),
    ).toBeTruthy();
  });

  it("renders the Embedder and Backing columns, using — for a null isolate value and a null column total", async () => {
    installLogLevelsBridge(defaultSnapshot());
    installHeapSnapshotBridge(() => Promise.resolve(null));
    const breakdown: DesktopJsHeapBreakdown = {
      capturedAt: 1_700_000_000_000,
      workingSetBytes: null,
      isolates: [
        {
          kind: "page",
          url: "app://renderer/index.html",
          usedBytes: 40 * 1024 * 1024,
          totalBytes: 60 * 1024 * 1024,
          embedderBytes: 5 * 1024 * 1024,
          backingStorageBytes: null,
        },
        {
          kind: "worker",
          url: "app://renderer/assets/worker-DMI2JaPh.js",
          usedBytes: 3 * 1024 * 1024,
          totalBytes: 4 * 1024 * 1024,
          embedderBytes: null,
          backingStorageBytes: null,
        },
      ],
    };
    const measureJsHeaps = vi.fn(() =>
      Promise.resolve<DesktopJsHeapBreakdown | null>(breakdown),
    );
    installJsHeapBridge(measureJsHeaps);
    renderPanel(makeHost(makeSupportBridge({})));

    fireEvent.click(
      await screen.findByRole("button", { name: "Measure JS heaps" }),
    );
    await waitFor(() => {
      expect(measureJsHeaps).toHaveBeenCalled();
    });

    const table = await screen.findByRole("table");
    expect(
      within(table).getByRole("columnheader", { name: "Live" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Committed" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Embedder" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Backing" }),
    ).toBeTruthy();

    const [pageRow, workerRow, footerRow] = within(table)
      .getAllByRole("row")
      .slice(1);
    const pageCells = within(pageRow).getAllByRole("cell");
    const workerCells = within(workerRow).getAllByRole("cell");
    const footerCells = within(footerRow).getAllByRole("cell");

    // Page row: Embedder carries a real number, Backing is null.
    expect(pageCells[3].textContent).toBe(formatMemoryBytes(5 * 1024 * 1024));
    expect(pageCells[4].textContent).toBe("—");
    // Worker row: both out-of-heap columns are null.
    expect(workerCells[3].textContent).toBe("—");
    expect(workerCells[4].textContent).toBe("—");
    // Footer: Embedder totals the one isolate that reported a number;
    // Backing stays — because every isolate reported null for it.
    expect(footerCells[3].textContent).toBe(formatMemoryBytes(5 * 1024 * 1024));
    expect(footerCells[4].textContent).toBe("—");
  });

  it("toasts when measuring JS heaps returns null", async () => {
    installLogLevelsBridge(defaultSnapshot());
    installHeapSnapshotBridge(() => Promise.resolve(null));
    const measureJsHeaps = vi.fn(() =>
      Promise.resolve<DesktopJsHeapBreakdown | null>(null),
    );
    installJsHeapBridge(measureJsHeaps);
    renderPanel(makeHost(makeSupportBridge({})));

    const button = await screen.findByRole("button", {
      name: "Measure JS heaps",
    });
    fireEvent.click(button);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't measure this window's JS heaps",
      );
    });
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("serializes the heap snapshot and the JS heap measurement through their shared mutation scope", async () => {
    installLogLevelsBridge(defaultSnapshot());
    // Seeded with a callable rather than `null`: the executor runs
    // synchronously, but TypeScript cannot see that and narrows a
    // `null`-initialised binding to `null` for the rest of the test.
    let resolveCapture: (path: string | null) => void = () => undefined;
    const capturePromise = new Promise<string | null>((resolve) => {
      resolveCapture = resolve;
    });
    const takeHeapSnapshot = vi.fn(() => capturePromise);
    installHeapSnapshotBridge(takeHeapSnapshot);
    const measureJsHeaps = vi.fn(() =>
      Promise.resolve<DesktopJsHeapBreakdown | null>(null),
    );
    installJsHeapBridge(measureJsHeaps);
    renderPanel(makeHost(makeSupportBridge({})));

    const captureButton = await screen.findByTestId(
      "diagnostics-capture-heap-snapshot",
    );
    const measureButton = await screen.findByRole("button", {
      name: "Measure JS heaps",
    });

    fireEvent.click(captureButton);
    await waitFor(() => {
      expect(takeHeapSnapshot).toHaveBeenCalledTimes(1);
    });

    // The measure button is its own mutation observer - it is not disabled by
    // capture being pending, so this click genuinely fires
    // `measureMutation.mutate()` rather than being a no-op the panel refuses.
    expect(measureButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(measureButton);

    // Let the click's mutate() call and TanStack Query's shared-scope check
    // settle before asserting the negative: the bridge fn itself must not
    // have run yet, because it is queued behind the still-pending capture.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(measureJsHeaps).not.toHaveBeenCalled();

    resolveCapture("/tmp/heap-1.heapsnapshot");

    await waitFor(() => {
      expect(measureJsHeaps).toHaveBeenCalledTimes(1);
    });
  });

  // Both groups render in every shell — with their own "only on desktop"
  // line when a bridge is missing — so the search index offers them always.
  // Both ends: a bridge-dependent anchor would fail the absent case.
  it("matches the search index with every bridge absent", () => {
    const host = makeHost(null);
    renderPanel(host);

    assertSettingsSearchTargets(
      "app-diagnostics",
      {
        runnerHost: host,
        featureSettings: null,
        mobileApp: false,
        webApp: false,
        phoneLayout: false,
        soundtrackOffered: false,
        soundtrackRecordingOffered: false,
        soundtrackOn: false,
        tracyOn: false,
      },
      document.body,
    );
  });

  it("matches the search index with every bridge present", async () => {
    installLogLevelsBridge(defaultSnapshot());
    installHeapSnapshotBridge(() => Promise.resolve(null));
    const host = makeHost(makeSupportBridge({}));
    renderPanel(host);
    await screen.findByTestId("settings-log-level-desktop");

    assertSettingsSearchTargets(
      "app-diagnostics",
      {
        runnerHost: host,
        featureSettings: null,
        mobileApp: false,
        webApp: false,
        phoneLayout: false,
        soundtrackOffered: false,
        soundtrackRecordingOffered: false,
        soundtrackOn: false,
        tracyOn: false,
      },
      document.body,
    );
  });
});
