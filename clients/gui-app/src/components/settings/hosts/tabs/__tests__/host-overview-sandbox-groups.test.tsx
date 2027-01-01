import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  sandboxSummarySchema,
  type SandboxCost,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import type {
  SandboxControlFailure,
  SandboxCostFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  agentSessionFixture,
  sandboxCostFixture,
  sandboxOperationFixture,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import type { SandboxRowOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { createFakeRunnerHost } from "../../../../../../__tests__/create-fake-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  nextListRead,
  recordSetupRead,
  useSetupAfter,
} from "@/hooks/sandboxes/use-sandbox-setup-held";

const mocks = vi.hoisted(() => ({
  summaries: [] as SandboxSummary[],
  listError: false,
  configurationsComplete: true,
  operation: null as SandboxRowOperation | null,
  binding: null as FakeSandboxBinding | null,
  getSandboxCost:
    vi.fn<(sandboxId: string) => Promise<SandboxCostFetchResult>>(),
  settingsStatus: vi.fn<(sandbox: SandboxSummary | null) => void>(),
  settingsItems: [] as { kind: string; status: string }[],
  navigate: vi.fn(),
  navigateToTabIntent: vi.fn(),
  writeText: vi.fn<(text: string) => Promise<void>>(),
  listCosts: null as { sandboxes: SandboxCost[] } | null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: mocks.navigateToTabIntent,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: mocks.summaries },
    isError: mocks.listError,
    isFetching: false,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: mocks.listCosts, isError: false }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-refresh-sandbox-costs", () => ({
  useRefreshSandboxCosts: () => undefined,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: null }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: [{ kind: "personal" }],
      teamEnvironmentIds: new Set<string>(),
      complete: mocks.configurationsComplete,
      personalEnvironmentId: null,
    }),
    useSandboxWakeString: () => null,
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-operation", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-operation")
  >()),
  useSandboxOperation: () => mocks.operation,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-settings-status", () => ({
  useSandboxSettingsStatus: (sandbox: SandboxSummary | null) => {
    mocks.settingsStatus(sandbox);
    return {
      data: sandbox === null ? undefined : { items: mocks.settingsItems },
    };
  },
}));
// The secrets panel's live parts dial the sandbox host and have their own tests.
vi.mock("@/hooks/sandboxes/use-sandbox-grants-query", () => ({
  useSandboxGrants: () => ({ data: undefined, fetchStatus: "idle" }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-egress-events", () => ({
  useSandboxEgressEvents: () => ({ events: [], applied: null }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => false,
  useHostMethodSupport: () => false,
}));
// These three need the host runtime; none is about the sandbox's own groups.
vi.mock("@/components/settings/panels/diagnostics-settings-panel", () => ({
  HostDiagnosticsTab: () => <div data-testid="host-logs" />,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
vi.mock(
  "@/components/settings/move/one-plan/use-local-upgrade-card-shown",
  () => ({ useLocalUpgradeCardShown: () => false }),
);

import { HostOverviewDiagnosticsTab } from "@/components/settings/hosts/tabs/host-overview-diagnostics-tab";
import { HostOverviewMainTab } from "@/components/settings/hosts/tabs/host-overview-main-tab";
import { HostRunningTab } from "@/components/settings/hosts/tabs/host-running-tab";
import { SandboxHeaderActions } from "@/components/hosts/sandbox-card";
import { hostRunningState } from "@/components/settings/hosts/tabs/host-running-state";
import { sandboxHeaderMenu } from "@/components/hosts/__tests__/sandbox-header-menu";

const VIEWER = "user-viewer";
const DAY = 1_791_000_000_000;
const CHANGE = "Change how long it stays on";

beforeEach(() => {
  const fake = createFakeSandboxBinding();
  const auth = { ...fake.auth, getSandboxCost: mocks.getSandboxCost };
  mocks.binding = { ...fake, auth };
  mocks.getSandboxCost.mockReset();
  mocks.getSandboxCost.mockResolvedValue({
    kind: "ok",
    cost: sandboxCostFixture({ state: "awake", frozen: false }),
  });
  mocks.configurationsComplete = true;
  mocks.listError = false;
  mocks.operation = null;
  mocks.listCosts = null;
  mocks.settingsItems = [];
  mocks.settingsStatus.mockClear();
  mocks.navigateToTabIntent.mockClear();
  mocks.writeText.mockReset();
  mocks.writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: mocks.writeText },
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "viewer" },
  });
});
afterEach(() => {
  cleanup();
  act(() => useSetupAfter.setState(new Map(), true));
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

function sandboxOf(overrides: Partial<SandboxSummary>): HostScopeSandbox {
  // An environment no team holds, so the row is the viewer's own.
  const summary = sandboxSummaryFixture({
    environmentId: "env-personal",
    ...overrides,
  });
  mocks.summaries = [summary];
  return {
    state: summary.state,
    registryState: summary.state,
    frozen: summary.frozen,
    summary,
    ownerKind: "user",
    teamOwned: false,
  };
}

function sandboxOwnedBy(
  ownerKind: HostScopeSandbox["ownerKind"],
  overrides: Partial<SandboxSummary>,
): HostScopeSandbox {
  return {
    ...sandboxOf(overrides),
    ownerKind,
    teamOwned: ownerKind === "team",
  };
}

/** Renders `ui`, and returns what draws another in its place on the same page. */
function renderWithProviders(ui: ReactNode): (next: ReactNode) => void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = createFakeRunnerHost({});
  const page = (shown: ReactNode) => (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={client}>{shown}</QueryClientProvider>
    </RunnerHostProvider>
  );
  const { rerender } = render(page(ui));
  return (next) => rerender(page(next));
}

function overview(
  sandbox: HostScopeSandbox | null,
  sessions: HostStatusSessions | null,
  onOpenRunning: () => void,
): ReactNode {
  return (
    <HostOverviewMainTab
      duplicateNameCount={1}
      scope={hostScopeFixture({})}
      hostId="host-sbx-1"
      hostName="build-box"
      usable={false}
      connecting={false}
      shownFromRow
      hasPageContext
      canEdit
      environmentId="env-personal"
      environmentName="Personal"
      isTeamEnvironment={false}
      isLocalSettingsHost={false}
      onOpenOwnSettings={null}
      retryInventory={null}
      sandbox={sandbox}
      running={hostRunningState({
        usable: sessions !== null,
        connecting: false,
        sandbox,
        status: sessions === null ? undefined : { sessions },
        statusFailed: false,
        statusLive: true,
      })}
      onOpenRunning={onOpenRunning}
      overrides={null}
      createdAt={null}
      installInfoDegrade={null}
      record={null}
      recordLoading={false}
      recordReadFailed={false}
      service={null}
    />
  );
}

function diagnostics(sandbox: HostScopeSandbox): ReactNode {
  return (
    <HostOverviewDiagnosticsTab
      scope={hostScopeFixture({})}
      hostName="build-box"
      hostHealthState="online"
      environmentName="Personal"
      sandbox={sandbox}
      binding={null}
    />
  );
}

function renderOverview(overrides: Partial<SandboxSummary>): void {
  renderWithProviders(overview(sandboxOf(overrides), null, vi.fn()));
}

function renderDiagnostics(overrides: Partial<SandboxSummary>): void {
  renderWithProviders(diagnostics(sandboxOf(overrides)));
}

function fact(name: string): string | null {
  return screen.queryByTestId(`sandbox-card-${name}`)?.textContent ?? null;
}

describe("sandbox facts", () => {
  it("omits While asleep when the period is known but the program state is missing", () => {
    renderOverview({
      state: "suspended",
      keepProgramsMinutes: 1440,
      programsUntil: Date.now() + 60000,
      createdByTaskId: "task",
      createdByTaskTitle: "Build",
    });
    expect(fact("created-for")).toBe(", for Build");
    expect(screen.queryByText("While asleep")).toBeNull();
    expect(screen.queryByText("Files only")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["tomorrow", null, undefined])(
    "omits While asleep when saved programs have no readable deadline (%s)",
    (programsUntil) => {
      const summary = sandboxSummarySchema.parse({
        ...sandboxSummaryFixture({ state: "suspended" }),
        keepProgramsMinutes: 1440,
        programState: "saved",
        programsUntil,
      });
      expect(summary.programState).toBe("saved");
      renderOverview(summary);
      expect(screen.queryByText("While asleep")).toBeNull();
      expect(screen.queryByText("Files only")).toBeNull();
      expect(
        screen.queryByText("Paused programs and unsaved work are lost."),
      ).toBeNull();
    },
  );

  it.each([
    ["pending", "Saving programs…"],
    ["files-only", "Files only"],
  ] as const)("shows %s without a deadline", (programState, label) => {
    renderOverview({ state: "suspended", programState, programsUntil: null });
    expect(screen.getByText(label)).toBeDefined();
  });

  it("shows deletion due while the server still has the sleeping programs", () => {
    const due = Date.now() - 60000;
    renderOverview({
      state: "suspended",
      keepProgramsMinutes: 1440,
      programState: "saved",
      programsUntil: due,
      destroyAt: due,
    });
    expect(screen.getByText("Deletion due")).toBeDefined();
    expect(screen.queryByText("Files only")).toBeNull();
  });

  it("shows files only when the program period itself has ended", () => {
    renderOverview({
      state: "suspended",
      keepProgramsMinutes: 1440,
      programState: "saved",
      programsUntil: Date.now() - 60000,
      destroyAt: null,
    });
    expect(screen.getByText("Files only")).toBeDefined();
    expect(screen.queryByText("Deletion due")).toBeNull();
  });

  it.each([
    { title: "Sandbox setup", shown: "Sandbox setup" },
    { title: "", shown: "Untitled task" },
  ])(
    "names the task it was created for as $shown, and opens it",
    ({ title, shown }) => {
      renderOverview({
        createdByTaskId: "epic-7",
        createdByTaskTitle: title,
      });
      expect(fact("created-for")).toBe(`, for ${shown}`);
      fireEvent.click(screen.getByRole("button", { name: "Open task" }));
      expect(mocks.navigateToTabIntent).toHaveBeenCalledWith(
        mocks.navigate,
        expect.objectContaining({ epicId: "epic-7" }),
        undefined,
      );
    },
  );

  it.each(["epic-7", null])(
    "names no task without a title (task %s)",
    (createdByTaskId) => {
      renderOverview({ createdByTaskId, createdByTaskTitle: null });
      expect(fact("created-for")).toBeNull();
      expect(screen.queryByRole("button", { name: "Open task" })).toBeNull();
    },
  );

  it.each([
    [{}, "you"],
    [{ burst: true }, "an agent"],
    [{ kind: "automation" }, "the first shell"],
  ] as const)("says who added it (%o)", (row, startedBy) => {
    renderOverview(row);
    expect(fact("started-by")).toBe(` by ${startedBy}`);
  });

  it("says in Diagnostics who kept an agent's sandbox", () => {
    renderDiagnostics({
      burst: false,
      keptBy: { userId: VIEWER, displayName: "Vera Viewer" },
    });
    expect(fact("kept-by")).toBe("You");
    cleanup();
    renderDiagnostics({ burst: true });
    expect(fact("kept-by")).toBeNull();
  });

  it("names no starter for an unattributed row until every team answered", () => {
    mocks.configurationsComplete = false;
    renderOverview({ createdBy: null });
    expect(fact("started-by")).toBeNull();
  });

  it("changes how long it stays on from the one Change beside it", async () => {
    renderOverview({ state: "suspended" });
    fireEvent.click(screen.getByRole("button", { name: CHANGE }));
    expect(await screen.findByTestId("sandbox-idle-settings")).toBeDefined();
  });

  it("closes the Idle settings dialog for good once credits run out", async () => {
    const show = renderWithProviders(overview(sandboxOf({}), null, vi.fn()));
    fireEvent.click(screen.getByRole("button", { name: CHANGE }));
    expect(await screen.findByTestId("sandbox-idle-settings")).toBeDefined();
    show(overview(sandboxOf({ frozen: true }), null, vi.fn()));
    expect(screen.queryByTestId("sandbox-idle-settings")).toBeNull();
    show(overview(sandboxOf({}), null, vi.fn()));
    expect(screen.queryByTestId("sandbox-idle-settings")).toBeNull();
  });

  it("lets a team viewer change when an idle sandbox sleeps and how long it is kept", () => {
    renderWithProviders(
      <ConfigurationSourceContext.Provider value={teamConfigSource("viewer")}>
        {overview(sandboxOwnedBy("team", {}), null, vi.fn())}
      </ConfigurationSourceContext.Provider>,
    );
    expect(
      screen.getByRole("button", { name: CHANGE }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("offers no Change on a frozen sandbox", () => {
    renderOverview({ state: "suspended", frozen: true });
    expect(screen.queryByRole("button", { name: /^Change/ })).toBeNull();
  });

  it.each([
    { guestConfigured: null, failureCode: null, reference: "" },
    {
      guestConfigured: false,
      failureCode: null,
      reference: " Support reference: SBX-0520",
    },
    { guestConfigured: false, failureCode: "boot-timeout", reference: "" },
  ])(
    "counts an awake sandbox's applied settings (configured $guestConfigured, code $failureCode)",
    ({ guestConfigured, failureCode, reference }) => {
      mocks.settingsItems = [{ kind: "secrets", status: "applied" }];
      renderDiagnostics({ guestConfigured, failureCode });
      const line = fact("settings");
      expect(line).toMatch(
        guestConfigured === false ? /^1 of 2 applied/ : /^1 of 1 applied/,
      );
      expect(line?.endsWith(`.${reference}`)).toBe(true);
      expect(mocks.settingsStatus).toHaveBeenLastCalledWith(mocks.summaries[0]);
    },
  );

  it.each([
    {
      arriving: "other kinds",
      items: [
        { kind: "secret", status: "applied" },
        { kind: "skill", status: "pending" },
        { kind: "mcp_server", status: "received" },
        { kind: "hook", status: "pending" },
      ],
      line: "1 of 4 appliedSecrets applied.",
    },
    {
      arriving: "the rest of one step",
      items: [
        { kind: "secret", status: "applied" },
        { kind: "secret", status: "pending" },
      ],
      line: "0 of 1 applied",
    },
  ])(
    "counts the steps still arriving (settings of $arriving)",
    ({ items, line }) => {
      mocks.settingsItems = items;
      renderDiagnostics({});
      expect(fact("settings")).toBe(line);
    },
  );

  it("draws no Settings row for an awake sandbox that reports no steps", () => {
    renderDiagnostics({});
    expect(fact("settings")).toBeNull();
  });

  it("never reads a suspended sandbox's own host, and says its failed setup", () => {
    renderDiagnostics({ state: "suspended", guestConfigured: false });
    expect(fact("settings")).toBe("Didn't apply");
    expect(mocks.settingsStatus).toHaveBeenCalled();
    expect(
      mocks.settingsStatus.mock.calls.filter(([sandbox]) => sandbox !== null),
    ).toEqual([]);
  });

  it("hides stale settings status while a refresh of the cached list has failed or the host went offline, then restores it while keeping Activity", () => {
    mocks.settingsItems = [{ kind: "secrets", status: "applied" }];
    const box = sandboxOf({ state: "awake", guestConfigured: false });
    const show = renderWithProviders(diagnostics(box));
    expect(fact("settings")).toContain("Support reference: SBX-0520");
    expect(activityLines().join()).toContain("Created");

    mocks.listError = true;
    show(diagnostics(box));
    expect(fact("settings")).toBeNull();
    expect(activityLines().join()).toContain("Created");

    mocks.listError = false;
    show(diagnostics(box));
    expect(fact("settings")).toContain("Support reference: SBX-0520");

    act(() => {
      observeSandboxSetup([offlineSandboxHost("host-sbx-1")], new Set());
    });
    expect(fact("settings")).toBeNull();
    expect(activityLines().join()).toContain("Created");

    act(() => {
      observeSandboxSetup([sandboxHostEntry("host-sbx-1", null)], new Set());
      recordSetupRead(mocks.summaries, nextListRead());
    });
    expect(fact("settings")).toContain("Support reference: SBX-0520");
  });

  it.each([
    { failureCode: null, text: "sbx_1" },
    { failureCode: "boot-timeout", text: "SBX-0414 · sbx_1" },
  ])(
    "shows and copies the support reference $text",
    ({ failureCode, text }) => {
      renderDiagnostics({ failureCode });
      expect(fact("support-reference")).toBe(text);
      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
      expect(mocks.writeText).toHaveBeenCalledWith(text);
    },
  );
});

/** `count` suspends and resumes, oldest first, as the ledger's History. */
function ledger(count: number): SandboxCost {
  return sandboxCostFixture({
    state: "awake",
    frozen: false,
    history: Array.from({ length: count }, (_, index) => ({
      ...sandboxOperationFixture({
        at: DAY + index * 60_000,
        fromState: index % 2 === 0 ? "awake" : "suspended",
        state: index % 2 === 0 ? "suspended" : "awake",
        cause: index % 2 === 0 ? "verb" : "wake",
        outcomeCause: index % 2 === 0 ? "verb" : "wake",
      }),
      untilAt: index === count - 1 ? null : DAY + (index + 1) * 60_000,
      millicredits: 0,
    })),
  });
}

function failedResume(): Extract<
  SandboxRowOperation,
  { readonly kind: "failed" }
> {
  return {
    kind: "failed",
    verb: "resume",
    error: new SandboxOperationError(refusal(502, "provider_failed")),
    code: "provider_failed",
    reference: "SBX-0507",
    record: 1,
  };
}

function activityLines(): string[] {
  return within(screen.getByTestId("host-overview-sandbox-activity"))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

describe("sandbox Activity in Diagnostics", () => {
  it("lists a failed operation first, then four events newest first, and the rest on request", async () => {
    mocks.operation = failedResume();
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(6) });
    renderDiagnostics({});
    await screen.findByRole("button", { name: "Show 2 earlier" });

    const [failure, ...events] = activityLines();
    expect(failure).toContain("Support reference: SBX-0507");
    expect(events).toHaveLength(4);
    expect(events[0]).toContain("Resumed");
    expect(events[0]).toContain("awake from then");

    fireEvent.click(screen.getByRole("button", { name: "Show 2 earlier" }));
    expect(activityLines()).toHaveLength(7);

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(activityLines()).toHaveLength(5);
    expect(
      screen.getByRole("button", { name: "Show 2 earlier" }),
    ).toBeDefined();
  });

  it("moves a keyboard's focus to the first earlier event it shows", async () => {
    mocks.operation = failedResume();
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(6) });
    renderDiagnostics({});
    (await screen.findByRole("button", { name: "Show 2 earlier" })).focus();
    await userEvent.setup().keyboard("{Enter}");
    const group = screen.getByTestId("host-overview-sandbox-activity");
    // The failed operation, then the four events already shown.
    expect(document.activeElement).toBe(
      within(group).getAllByRole("listitem")[5],
    );
  });

  it("is absent with no history and no failed operation", () => {
    renderDiagnostics({ state: "creating" });
    expect(screen.queryByTestId("host-overview-sandbox-activity")).toBeNull();
  });
  it("reads the ledger's History over the list's cost row, which has none", async () => {
    mocks.listCosts = {
      sandboxes: [sandboxCostFixture({ state: "awake", frozen: false })],
    };
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(2) });
    renderDiagnostics({});

    await waitFor(() =>
      expect(activityLines().join()).toContain("awake from then"),
    );
  });

  describe("a failed resume's credit refusal, by whose sandbox it is", () => {
    const NEUTRAL = "Not enough credits to wake this sandbox for an hour.";
    const UNKNOWN_OWNER = { environmentId: null, createdBy: null };

    type Refusal = Extract<SandboxControlFailure, { readonly kind: "refused" }>;

    function refusedResume(failure: Refusal): SandboxRowOperation {
      return {
        ...failedResume(),
        error: new SandboxOperationError(failure),
        code: failure.code,
      };
    }

    function historyOf(
      owner: Partial<SandboxSummary>,
      failure: Refusal,
    ): string {
      mocks.operation = refusedResume(failure);
      renderDiagnostics({ state: "suspended", ...owner });
      return screen.getByTestId("sandbox-activity-operation-failure")
        .textContent;
    }

    const shortfall = {
      ...refusal(402, "insufficient_credit"),
      reason: "denied",
      shortfallMc: 210,
    };

    it("does not call an unknown sandbox's frozen refusal Personal's", () => {
      const history = historyOf(UNKNOWN_OWNER, refusal(402, "sandbox_frozen"));

      expect(history).toContain("This sandbox is out of credits.");
      expect(history).not.toContain("Add credits to wake it.");
    });

    it.each(["personal", null, "team-allowance"] as const)(
      "tells no amount as the person's own while the owner is not known (%s pot)",
      (creditSource) => {
        const history = historyOf(UNKNOWN_OWNER, {
          ...shortfall,
          creditSource,
        });

        expect(history).toContain(NEUTRAL);
        expect(history).not.toContain("$0.21");
        expect(history).not.toContain("Your credits");
        expect(history).not.toContain("allowance");
      },
    );

    it.each([
      {
        creditSource: "team" as const,
        reason: "denied",
        sentence: "The team's credits don't cover an hour of this sandbox.",
      },
      {
        creditSource: "personal" as const,
        reason: "unverified",
        sentence:
          "Traycer couldn't confirm your credit balance. Try again in a moment.",
      },
      {
        creditSource: "personal" as const,
        reason: "unsupported-subscription",
        sentence: "Your plan doesn't include sandboxes.",
      },
    ])(
      "keeps the $creditSource pot's $reason sentence while the owner is not known",
      ({ creditSource, reason, sentence }) => {
        const history = historyOf(UNKNOWN_OWNER, {
          ...shortfall,
          creditSource,
          reason,
        });

        expect(history).toContain(sentence);
        expect(history).not.toContain(NEUTRAL);
      },
    );

    it("tells the person's own amount on their own sandbox", () => {
      const history = historyOf({}, { ...shortfall, creditSource: "personal" });

      expect(history).toContain(
        "Your credits don't cover an hour of this sandbox. Add $0.21 and try again.",
      );
      expect(history).not.toContain(NEUTRAL);
    });
  });
});

const SESSIONS: HostStatusSessions = {
  agents: [
    agentSessionFixture({ sessionId: "c1", name: "Planner" }),
    agentSessionFixture({ sessionId: "c2", name: "Builder" }),
    agentSessionFixture({ sessionId: "c3", name: "Reviewer" }),
    agentSessionFixture({ sessionId: "c4", name: null }),
  ],
  terminals: [
    terminalSessionFixture({ sessionId: "t1", name: "build" }),
    terminalSessionFixture({ sessionId: "t2", name: "tests" }),
  ],
};

function runningTab(sessions: HostStatusSessions | null): ReactNode {
  return (
    <HostRunningTab
      hostId="host-sbx-1"
      hostName="build-box"
      state={hostRunningState({
        usable: sessions !== null,
        connecting: false,
        sandbox: null,
        status: sessions === null ? undefined : { sessions },
        statusFailed: false,
        statusLive: true,
      })}
    />
  );
}

function runningGroups(): Record<string, readonly (string | null)[]> {
  return Object.fromEntries(
    screen.queryAllByRole("region").map((group) => [
      within(group).getByRole("heading").textContent,
      within(group)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ]),
  );
}

describe("Running", () => {
  it.each([
    ["a sandbox", () => sandboxOf({})],
    ["a computer", () => null],
  ])("is one row on %s's Overview, which opens the tab", (_host, make) => {
    const open = vi.fn();
    renderWithProviders(overview(make(), SESSIONS, open));
    const row = screen.getByTestId("host-overview-running");
    expect(row.textContent).toBe("Running4 waiting · 2 terminals");
    fireEvent.click(row);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("lists every session, the unnamed too, by whether it works now", () => {
    renderWithProviders(
      runningTab({
        ...SESSIONS,
        agents: [
          ...SESSIONS.agents,
          agentSessionFixture({
            sessionId: "c5",
            name: "Tester",
            working: true,
          }),
        ],
      }),
    );
    expect(runningGroups()).toEqual({
      Working1: ["Tester"],
      Waiting4: ["Planner", "Builder", "Reviewer", "Agent"],
      Terminals2: ["build", "tests"],
    });
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("finds one among many by name, and says so when none matches", () => {
    const agents = Array.from({ length: 9 }, (_, place) =>
      agentSessionFixture({ sessionId: `c${place}`, name: `Agent ${place}` }),
    );
    renderWithProviders(runningTab({ agents, terminals: [] }));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "agent 7" } });
    expect(runningGroups()).toEqual({ Waiting1: ["Agent 7"] });
    fireEvent.change(search, { target: { value: "nobody" } });
    expect(runningGroups()).toEqual({});
    expect(screen.getByRole("status").textContent).toBe("No matches");
  });

  it("says so when nothing is open, and when the host is offline", () => {
    renderWithProviders(runningTab({ agents: [], terminals: [] }));
    expect(screen.getByTestId("host-running-empty").textContent).toContain(
      "Nothing is running on build-box",
    );
    cleanup();
    renderWithProviders(runningTab(null));
    expect(screen.getByTestId("host-running-empty").textContent).toBe(
      "Nothing shows while build-box is offline",
    );
  });
});

describe("Cost", () => {
  it("folds the ledger open under its row, and closed again", () => {
    renderOverview({});
    const cost = within(screen.getByTestId("host-overview-cost"));
    expect(screen.queryByTestId("sandbox-card-cost")).toBeNull();
    fireEvent.click(cost.getByRole("button", { expanded: false }));
    expect(screen.getByTestId("sandbox-card-cost")).toBeDefined();
    fireEvent.click(cost.getByRole("button", { expanded: true }));
    expect(screen.queryByTestId("sandbox-card-cost")).toBeNull();
  });

  it.each(["user", "team"] as const)(
    "says a %s sandbox's cost isn't known yet while its ledger must say it",
    (ownerKind) => {
      const sandbox = sandboxOwnedBy(ownerKind, { state: "resuming" });
      renderWithProviders(overview(sandbox, null, vi.fn()));
      expect(screen.getByTestId("host-overview-cost").textContent).toBe(
        "CostNot known yet",
      );
    },
  );

  it("has no row for a team's sandbox with no price", () => {
    renderWithProviders(
      overview(sandboxOwnedBy("team", { priceMcPerHour: null }), null, vi.fn()),
    );
    expect(screen.queryByTestId("host-overview-cost")).toBeNull();
    cleanup();
    renderWithProviders(overview(sandboxOwnedBy("team", {}), null, vi.fn()));
    expect(screen.getByTestId("host-overview-cost")).toBeDefined();
  });
});

describe("Stays on", () => {
  it("has no row while an agent's sandbox is known only from a cached list", () => {
    const sandbox = sandboxOf({ burst: true });
    const show = renderWithProviders(overview(sandbox, null, vi.fn()));
    expect(screen.getByTestId("host-overview-stays-on")).toBeDefined();
    show(overview({ ...sandbox, cachedListOnly: true }, null, vi.fn()));
    expect(screen.queryByTestId("host-overview-stays-on")).toBeNull();
  });
});

describe("order of a page", () => {
  function shown(ids: readonly string[]): (string | undefined)[] {
    return screen
      .getAllByTestId((id) => ids.includes(id))
      .map((group) => group.dataset.testid);
  }

  it("has a sandbox's rows where a computer has its own, plus Cost", () => {
    const rows = [
      "host-overview-running",
      "host-settings-source",
      "host-overview-stays-on",
      "host-overview-cost",
      "host-settings-link-providers",
      "host-settings-link-variables",
      "host-settings-link-worktrees",
      "host-overview-details",
    ];
    renderWithProviders(overview(sandboxOf({}), SESSIONS, vi.fn()));
    expect(shown(rows)).toEqual(rows);
    cleanup();
    // The computer in this fixture is another one, which doesn't say how long
    // it stays on.
    renderWithProviders(overview(null, SESSIONS, vi.fn()));
    expect(shown(rows)).toEqual(
      rows.filter((row) => !/stays-on|cost/.test(row)),
    );
  });

  it("puts a sandbox's secrets, facts and activity before the logs", async () => {
    const groups = [
      "sandbox-card-secrets",
      "host-overview-sandbox-facts",
      "host-overview-sandbox-activity",
      "host-logs",
    ];
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(2) });
    renderDiagnostics({ phase: "ready" });
    await waitFor(() => expect(shown(groups)).toEqual(groups));
  });
});

function headerMenu(overrides: Partial<SandboxSummary>): ReactNode {
  return headerMenuOf(sandboxOf(overrides));
}

function headerMenuOf(sandbox: HostScopeSandbox): ReactNode {
  return (
    <SandboxHeaderActions
      sandbox={sandbox}
      onDestroyed={null}
      renderActions={sandboxHeaderMenu("build-box", true)}
    />
  );
}

function renderMenu(overrides: Partial<SandboxSummary>): void {
  renderWithProviders(headerMenu(overrides));
}

describe("sandbox header menu", () => {
  it("closes the Keep dialog for good once credits run out", async () => {
    const show = renderWithProviders(headerMenu({ burst: true }));
    fireEvent.click(screen.getByTestId("sandbox-card-keep"));
    expect(await screen.findByTestId("sandbox-confirm-keep")).toBeDefined();
    show(headerMenu({ burst: true, frozen: true }));
    expect(screen.queryByTestId("sandbox-confirm-keep")).toBeNull();
    show(headerMenu({ burst: true }));
    expect(screen.queryByTestId("sandbox-confirm-keep")).toBeNull();
  });

  it.each([
    { burst: false },
    { burst: true, setupBuild: true },
    { burst: true, state: "suspended", frozen: true },
    { burst: true, state: "failed" },
  ] as const)("offers no Keep for %o", (overrides) => {
    renderMenu(overrides);
    expect(screen.queryByTestId("sandbox-card-keep")).toBeNull();
    expect(screen.getByTestId("sandbox-card-copy-diagnostics")).toBeDefined();
  });

  it("copies the status, the history and a failed operation's raw code", async () => {
    mocks.operation = failedResume();
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(2) });
    renderMenu({});
    const item = screen.getByTestId("sandbox-card-copy-diagnostics");
    await waitFor(() => expect(item.hasAttribute("data-disabled")).toBe(false));
    fireEvent.click(item);
    const copied = mocks.writeText.mock.calls[0]?.[0] ?? "";
    expect(JSON.parse(copied)).toMatchObject({
      status: { "Operation failure code": "provider_failed" },
    });
    expect(copied).toContain("Resumed");
  });

  it("waits for the ledger before copying", () => {
    mocks.getSandboxCost.mockReturnValue(new Promise(() => undefined));
    renderMenu({});
    expect(
      screen
        .getByTestId("sandbox-card-copy-diagnostics")
        .hasAttribute("data-disabled"),
    ).toBe(true);
  });

  it("copies the diagnostics of a sandbox waiting for capacity, from a menu of its own", async () => {
    const operationId = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
    renderWithProviders(
      <SandboxHeaderActions
        sandbox={sandboxOf({
          state: "starting",
          capacityWaitSupported: true,
          wakeOperationId: operationId,
          capacityWait: { operationId, since: DAY },
        })}
        onDestroyed={null}
        renderActions={sandboxHeaderMenu("build-box", undefined)}
      />,
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: "More actions for build-box" }),
      { key: "ArrowDown" },
    );
    const item = screen.getByRole("menuitem", { name: "Copy diagnostics" });
    await waitFor(() => expect(item.hasAttribute("data-disabled")).toBe(false));
    fireEvent.click(item);
    expect(mocks.writeText).toHaveBeenCalledWith(
      expect.stringContaining("sbx_1"),
    );
  });

  it("offers a personal Automations host Copy diagnostics with no menu of its own", () => {
    renderWithProviders(
      <SandboxHeaderActions
        sandbox={sandboxOf({ kind: "automation" })}
        onDestroyed={null}
        renderActions={sandboxHeaderMenu("build-box", undefined)}
      />,
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: "More actions for build-box" }),
      { key: "ArrowDown" },
    );
    expect(
      screen.getByRole("menuitem", { name: "Copy diagnostics" }),
    ).toBeDefined();
  });
});

describe("who may change a sandbox", () => {
  function off(element: HTMLElement): boolean {
    return (
      element.hasAttribute("disabled") || element.hasAttribute("data-disabled")
    );
  }

  it("opens Change, Keep, Suspend and Destroy to a team viewer on a team's sandbox", () => {
    const sandbox = sandboxOwnedBy("team", { burst: true });
    renderWithProviders(
      <ConfigurationSourceContext.Provider value={teamConfigSource("viewer")}>
        {overview(sandbox, null, vi.fn())}
        {headerMenuOf(sandbox)}
      </ConfigurationSourceContext.Provider>,
    );
    expect(off(screen.getByRole("button", { name: CHANGE }))).toBe(false);
    for (const item of ["keep", "suspend", "destroy"]) {
      expect(off(screen.getByTestId(`sandbox-card-${item}`))).toBe(false);
    }
  });
});
