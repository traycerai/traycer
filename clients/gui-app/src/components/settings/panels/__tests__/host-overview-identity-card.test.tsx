// Use the ambient stream. The real scoped hook requires useAuthService.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Stub scope and binding to avoid starting a host runtime.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
    // The Overview's upgrade card counts the window's computers through the
    // scope for the window's own selection.
    useHostScopeFor: () => hostScopeFixture(scopeOverrides.current),
  };
});

const hostBindingMock = vi.hoisted(
  (): { current: { readonly hostClient: unknown } | null } => ({
    current: null,
  }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostOverviewPageContext } from "@/components/settings/hosts/host-overview-page-context";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  buildOverviewHostFixture,
  openHostOverviewMenu,
  updateCheckManifest,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { hostQueryKeys } from "@/lib/query-keys";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
});

const ALL_OVERVIEW_METHODS = [
  "host.status",
  "host.identity.get",
  "host.identity.set",
  "host.getInstallationInfo",
  "host.restart",
  "host.doctor",
  "host.update.check",
  "host.update.install",
  "diagnostics.logs.tail",
] as const;

function scopeFrom(
  hostId: string,
  fixture: OverviewHostFixture,
): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId,
      isLocalMachine: true,
      connectable: true,
    }),
    hostId,
    status: "ready",
    client: fixture.client,
  };
}

function makeRunnerHost(): IRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function mountWithUpdate(input: {
  readonly hostId: string;
  readonly isLocalMachine: boolean;
  readonly kind: "personal" | "sandbox";
  readonly sandbox: HostScopeSandbox | null;
}): void {
  const fixture = buildOverviewHostFixture({
    hostId: input.hostId,
    isLocalMachine: input.isLocalMachine,
    hostVersion: "1.5.0",
    overrideHandlers: {
      "host.update.check": () => ({
        outcome: "ok" as const,
        effectiveIncludePreReleases: false,
        includePreReleasesSource: "stable-default" as const,
        manifest: updateCheckManifest("1.6.0"),
      }),
    },
  });
  recordNegotiatedHostMethods(input.hostId, ALL_OVERVIEW_METHODS);
  hostBindingMock.current = { hostClient: fixture.client };
  scopeOverrides.current = {
    host: hostScopeOptionFixture({
      hostId: input.hostId,
      isLocalMachine: input.isLocalMachine,
      connectable: true,
      isActive: false,
      kind: input.kind,
      sandbox: input.sandbox,
    }),
    hostId: input.hostId,
    status: "ready",
    client: fixture.client,
  };
  renderPanel(undefined);
}

function renderPanel(queryClient: QueryClient | undefined): void {
  renderPanelContent(queryClient, <HostSettingsPanel />);
}

function renderPanelContent(
  queryClient: QueryClient | undefined,
  content: React.ReactNode,
): void {
  render(
    <QueryClientProvider
      client={
        queryClient ??
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        })
      }
    >
      <RunnerHostProvider runnerHost={makeRunnerHost()}>
        {content}
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

describe("<HostSettingsPanel /> Overview identity card — rename affordance and the deleted endpoint row", () => {
  it("keeps the duplicate ID through Rename and Escape without editing the ID", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanelContent(
      undefined,
      <HostOverviewPageContext.Provider
        value={{
          environmentId: "personal",
          isLocalSettingsHost: false,
          environmentName: "Personal",
          isTeamEnvironment: false,
          isStillLocal: false,
          isStillLocalViewedFromPersonal: false,
          onOpenStillLocalSettings: null,
          duplicateShortId: "0203",
          duplicateNameCount: 3,
          versionFacts: null,
          overrides: null,
        }}
      >
        <HostSettingsPanel />
      </HostOverviewPageContext.Provider>,
    );
    const header = await screen.findByTestId("host-identity-name-row");
    await within(header).findByText("Studio Mac");
    expect(screen.getByText("3 hosts share this name")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rename…" })).toBeNull();
    fireEvent.click(within(header).getByRole("button", { name: "Edit name" }));
    const input = await screen.findByTestId<HTMLInputElement>(
      "host-overview-name-input",
    );
    expect(input.value).toBe("Studio Mac");
    expect(within(header).getByText("0203")).toBeTruthy();
    fireEvent.change(input, { target: { value: "Changed" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(within(header).getByText("0203")).toBeTruthy();
    expect(within(header).getByText("Studio Mac")).toBeTruthy();
  });

  it("Edit name is reachable by its accessible name and swaps the heading for an inline input", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    // Wait for the name because the pencil appears before identity loads.
    // jsdom silently ignores clicks while it is disabled.
    await screen.findByText("Studio Mac");
    fireEvent.click(screen.getByRole("button", { name: "Edit name" }));

    // Replace the heading to avoid pushing content down with a new row.
    const input = await screen.findByTestId<HTMLInputElement>(
      "host-overview-name-input",
    );
    expect(input.value).toBe("Studio Mac");
    expect(
      within(screen.getByTestId("host-identity-card")).queryByRole("heading", {
        name: "Studio Mac",
      }),
    ).toBeNull();
  });

  it("the deleted `via relay… / ws://… pid N` endpoint row never renders", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    await screen.findByText("Studio Mac");
    expect(screen.queryByTestId("host-overview-endpoint")).toBeNull();
  });
});

describe("<HostSettingsPanel /> Overview identity card — Busy/Idle status", () => {
  it("reads 'Idle' with no live tone when the host reports no work", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      busy: false,
      busySessionCount: 0,
      busyBreakdown: {
        workingAgents: 0,
        activeTerminalAgents: 0,
        busyTerminals: 0,
        shells: null,
        scheduledWakes: null,
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    const chip = await screen.findByTestId("host-active-sessions");
    expect(chip.textContent).toBe("Idle");
    expect(chip.getAttribute("data-live")).toBe("false");
    expect(chip.className).not.toMatch(/emerald/);
  });

  it("shows Busy for a working agent without exposing a session breakdown", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      busy: true,
      busySessionCount: 1,
      busyBreakdown: {
        workingAgents: 1,
        activeTerminalAgents: 0,
        busyTerminals: 0,
        shells: null,
        scheduledWakes: null,
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    const chip = await screen.findByTestId("host-active-sessions");
    expect(chip.getAttribute("data-count")).toBe("1");
    expect(chip.getAttribute("data-live")).toBe("true");
    expect(chip.textContent).toBe("1 agent");
  });

  it("shows Busy when an older host reports only a session count", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      busy: true,
      busySessionCount: 2,
      busyBreakdown: null,
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    const chip = await screen.findByTestId("host-active-sessions");
    expect(chip.getAttribute("data-count")).toBe("2");
    expect(chip.textContent).toBe("2 sessions");
  });

  it("is ABSENT entirely while host.status has not resolved — not the same as a known zero", async () => {
    let releaseStatus: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      overrideHandlers: {
        "host.status": async () => {
          await gate;
          return {
            ready: true,
            hostVersion: "1.5.0",
            protocolVersion: { major: 1, minor: 1 },
            busy: true,
            busySessionCount: 1,
            updateProgress: null,
            busyBreakdown: null,
            // `null` = this fixture's host did not report the durable attempt,
            // which is exactly what host.status@1.2-and-older peers send.
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
            recordsHub: false,
          };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    // Before host.status answers, the count is unknown.
    await screen.findByText("Studio Mac");
    expect(screen.queryByTestId("host-active-sessions")).toBeNull();

    await act(async () => {
      releaseStatus?.();
      await gate;
    });

    expect(
      (await screen.findByTestId("host-active-sessions")).textContent,
    ).toBe("1 session");
  });

  it("keeps the busy chip on screen while host.status is refetching", async () => {
    let statusCalls = 0;
    let releaseRefetch: (() => void) | null = null;
    const refetchGate = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      overrideHandlers: {
        "host.status": async () => {
          statusCalls += 1;
          if (statusCalls > 1) {
            await refetchGate;
          }
          return {
            ready: true,
            hostVersion: "1.5.0",
            protocolVersion: { major: 1, minor: 2 },
            busy: true,
            busySessionCount: 2,
            updateProgress: null,
            busyBreakdown: {
              workingAgents: 0,
              activeTerminalAgents: 0,
              busyTerminals: 2,
              shells: null,
              scheduledWakes: null,
            },
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
            recordsHub: false,
          };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 } },
    });
    renderPanel(queryClient);

    const chip = await screen.findByTestId("host-active-sessions");
    expect(chip.textContent).toBe("2 terminals");

    act(() => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope("host-a", "host.status"),
      });
    });

    // Confirm a refetch started. A wrong key would also leave old data.
    await waitFor(() => {
      expect(statusCalls).toBe(2);
    });

    expect(screen.getByTestId("host-active-sessions").textContent).toBe(
      "2 terminals",
    );

    await act(async () => {
      releaseRefetch?.();
      await refetchGate;
    });

    expect(screen.getByTestId("host-active-sessions").textContent).toBe(
      "2 terminals",
    );
  });

  it("puts Computer on the name row and the running version on the fact line", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    const row = await screen.findByTestId("host-identity-name-row");
    expect(within(row).getByText("Computer")).toBeTruthy();
    const health = await screen.findByTestId("host-identity-health");
    expect(health.parentElement?.parentElement?.textContent).toContain(
      "macOS · arm64 · v1.5.0",
    );
  });
});

describe("<HostSettingsPanel /> Overview identity card actions", () => {
  it("keeps Update now in the header for computers and sandboxes", async () => {
    mountWithUpdate({
      hostId: "host-a",
      isLocalMachine: true,
      kind: "personal",
      sandbox: null,
    });

    const row = await screen.findByTestId("host-identity-name-row");
    const line = row.parentElement;
    if (line === null) throw new Error("the name row sits in no line");
    await within(line).findByRole("button", { name: "Update now" });
    await openHostOverviewMenu();
    const menu = screen.getByRole("menu");
    expect(within(menu).getByTestId("host-overview-restart")).not.toBeNull();
    expect(
      within(menu).queryByRole("menuitem", { name: "Activate" }),
    ).toBeNull();

    cleanup();
    resetNegotiatedManifests();
    mountWithUpdate({
      hostId: "host-sbx",
      isLocalMachine: false,
      kind: "sandbox",
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: sandboxSummaryFixture({
          hostId: "host-sbx",
          kind: "agent",
          burst: false,
        }),
        ownerKind: "unknown",
        teamOwned: false,
      },
    });

    const sandboxRow = await screen.findByTestId("host-identity-name-row");
    const sandboxLine = sandboxRow.parentElement;
    if (sandboxLine === null) throw new Error("the name row sits in no line");
    await within(sandboxLine).findByRole("button", { name: "Update now" });
    expect(
      within(sandboxLine).queryByRole("button", { name: "Activate" }),
    ).toBeNull();
    await openHostOverviewMenu();
    const sandboxMenu = screen.getByRole("menu");
    expect(
      within(sandboxMenu).getByTestId("host-overview-restart"),
    ).not.toBeNull();
  });
});

// Refetch clears the error and returns a query without data to pending.
// Keep Retry mounted while it runs. errorUpdateCount persists, so check
// both settled outcomes.
describe("<HostSettingsPanel /> Overview identity card — the failed-name retry", () => {
  /** A fixture whose identity read fails, then parks until the test releases it. */
  function buildRetryFixture(second: {
    readonly gate: Promise<void>;
    readonly succeeds: boolean;
  }): { readonly fixture: OverviewHostFixture; readonly calls: () => number } {
    let calls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      effectiveName: "Studio Mac",
      overrideHandlers: {
        "host.identity.get": async () => {
          calls += 1;
          if (calls === 1) throw new Error("identity read refused");
          await second.gate;
          if (!second.succeeds) throw new Error("identity read refused again");
          return {
            systemName: "studio.local",
            customName: "Studio Mac",
            effectiveName: "Studio Mac",
          };
        },
      },
    });
    return { fixture, calls: () => calls };
  }

  function mountRetryPanel(fixture: OverviewHostFixture): void {
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = { hostClient: fixture.client };
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);
  }

  // Use native disabled because jest-dom matchers are unavailable.
  function isDisabled(element: HTMLElement): boolean {
    return element instanceof HTMLButtonElement && element.disabled;
  }

  it("keeps 'Retry name' mounted and spinning for the whole retry it started", async () => {
    // Held in an object rather than a `let`: TS narrows a captured `let` to
    // `null` at the call site because it cannot prove the executor ran.
    const second: { release: () => void } = { release: () => undefined };
    const gate = new Promise<void>((resolve) => {
      second.release = resolve;
    });
    const { fixture, calls } = buildRetryFixture({ gate, succeeds: true });
    mountRetryPanel(fixture);

    const retry = await screen.findByTestId("host-overview-retry-identity");
    // An idle spinner would make the later spinner check meaningless.
    expect(retry.textContent).toBe("Retry name");
    expect(isDisabled(retry)).toBe(false);
    expect(
      screen.queryByTestId("host-overview-retry-identity-spinner"),
    ).toBeNull();

    fireEvent.click(retry);

    // Check identity because findBy alone would accept a remount.
    expect(
      await screen.findByTestId("host-overview-retry-identity-spinner"),
    ).toBeTruthy();
    expect(screen.getByTestId("host-overview-retry-identity")).toBe(retry);
    expect(isDisabled(retry)).toBe(true);
    expect(screen.queryByRole("button", { name: "Edit name" })).toBeNull();
    expect(calls()).toBe(2);

    await act(async () => {
      second.release();
      await gate;
    });

    expect(await screen.findByText("Studio Mac")).toBeTruthy();
  });

  it("hands the pencil back once the retry succeeds — the failure is not latched", async () => {
    const { fixture } = buildRetryFixture({
      gate: Promise.resolve(),
      succeeds: true,
    });
    mountRetryPanel(fixture);

    fireEvent.click(await screen.findByTestId("host-overview-retry-identity"));

    // Success retires Retry despite the retained error count.
    const pencil = await screen.findByRole("button", { name: "Edit name" });
    expect(isDisabled(pencil)).toBe(false);
    expect(screen.queryByTestId("host-overview-retry-identity")).toBeNull();
  });

  it("returns a pressable 'Retry name' when the retry fails again", async () => {
    const { fixture, calls } = buildRetryFixture({
      gate: Promise.resolve(),
      succeeds: false,
    });
    mountRetryPanel(fixture);

    fireEvent.click(await screen.findByTestId("host-overview-retry-identity"));

    // Another failure must release the spinner.
    await waitFor(() => {
      expect(calls()).toBe(2);
      expect(
        screen.queryByTestId("host-overview-retry-identity-spinner"),
      ).toBeNull();
    });
    const retry = screen.getByTestId("host-overview-retry-identity");
    expect(retry.textContent).toBe("Retry name");
    expect(isDisabled(retry)).toBe(false);
  });
});
