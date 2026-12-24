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
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import type {
  SandboxControlFailure,
  SandboxCostFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
// These two need the host runtime; neither is about the sandbox's own groups.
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

import { HostOverviewMainTab } from "@/components/settings/hosts/tabs/host-overview-main-tab";
import { SandboxHeaderActions } from "@/components/hosts/sandbox-card";

const VIEWER = "user-viewer";
const DAY = 1_791_000_000_000;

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
): ReactNode {
  return (
    <HostOverviewMainTab
      duplicateNameCount={1}
      scope={hostScopeFixture({})}
      hostId="host-sbx-1"
      hostName="build-box"
      hostHealthState="online"
      usable={false}
      connecting={false}
      shownFromRow
      hasPageContext
      canEdit
      environmentId="env-personal"
      environmentName="Personal"
      isTeamEnvironment={false}
      isLocalSettingsHost={false}
      retryInventory={null}
      sandbox={sandbox}
      sessions={sessions}
      inventoryBinding={null}
      about={null}
      installInfoDegrade={null}
      record={null}
      recordLoading={false}
      recordReadFailed={false}
      service={null}
    />
  );
}

function renderOverview(overrides: Partial<SandboxSummary>): void {
  renderWithProviders(overview(sandboxOf(overrides), null));
}

function fact(name: string): string | null {
  return screen.queryByTestId(`sandbox-card-${name}`)?.textContent ?? null;
}

describe("sandbox facts on the Overview", () => {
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
      expect(fact("created-for")).toBe(shown);
      fireEvent.click(screen.getByRole("button", { name: "Open task" }));
      expect(mocks.navigateToTabIntent).toHaveBeenCalledWith(
        mocks.navigate,
        expect.objectContaining({ epicId: "epic-7" }),
        undefined,
      );
    },
  );

  it.each(["epic-7", null])(
    "draws no Created for row without a title (task %s)",
    (createdByTaskId) => {
      renderOverview({ createdByTaskId, createdByTaskTitle: null });
      expect(fact("created-for")).toBeNull();
      expect(screen.queryByRole("button", { name: "Open task" })).toBeNull();
    },
  );

  it.each([
    { row: {}, startedBy: "You", keptBy: null },
    { row: { burst: true }, startedBy: "An agent", keptBy: null },
    {
      row: {
        burst: false,
        keptBy: { userId: VIEWER, displayName: "Vera Viewer" },
      },
      startedBy: "You",
      keptBy: "You",
    },
    {
      row: { kind: "automation" },
      startedBy: "The first shell",
      keptBy: null,
    },
  ] as const)(
    "says $startedBy started it, kept by $keptBy",
    ({ row, startedBy, keptBy }) => {
      renderOverview(row);
      expect(fact("started-by")).toBe(startedBy);
      expect(fact("kept-by")).toBe(keptBy);
    },
  );

  it("names no starter for an unattributed row until every team answered", () => {
    mocks.configurationsComplete = false;
    renderOverview({ createdBy: null });
    expect(fact("started-by")).toBeNull();
  });

  it.each(["when idle", "when asleep"])(
    "changes the idle settings from the Change beside %s",
    async (when) => {
      renderOverview({ state: "suspended" });
      fireEvent.click(screen.getByRole("button", { name: `Change ${when}` }));
      expect(await screen.findByTestId("sandbox-idle-settings")).toBeDefined();
    },
  );

  it("closes the Idle settings dialog for good once credits run out", async () => {
    const show = renderWithProviders(overview(sandboxOf({}), null));
    fireEvent.click(screen.getByRole("button", { name: "Change when idle" }));
    expect(await screen.findByTestId("sandbox-idle-settings")).toBeDefined();
    show(overview(sandboxOf({ frozen: true }), null));
    expect(screen.queryByTestId("sandbox-idle-settings")).toBeNull();
    show(overview(sandboxOf({}), null));
    expect(screen.queryByTestId("sandbox-idle-settings")).toBeNull();
  });

  it.each([
    { role: "viewer", ownerKind: "team", locked: true },
    { role: "viewer", ownerKind: "unknown", locked: true },
    { role: "viewer", ownerKind: "user", locked: false },
    { role: "admin", ownerKind: "team", locked: false },
    { role: "owner", ownerKind: "unknown", locked: false },
  ] as const)(
    "a $role's Change buttons on a sandbox of owner $ownerKind: locked $locked",
    ({ role, ownerKind, locked }) => {
      renderWithProviders(
        <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
          {overview(sandboxOwnedBy(ownerKind, {}), null)}
        </ConfigurationSourceContext.Provider>,
      );
      for (const when of ["when idle", "when asleep"]) {
        expect(
          screen
            .getByRole("button", { name: `Change ${when}` })
            .hasAttribute("disabled"),
        ).toBe(locked);
      }
    },
  );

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
      renderOverview({ guestConfigured, failureCode });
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
      renderOverview({});
      expect(fact("settings")).toBe(line);
    },
  );

  it("draws no Settings row for an awake sandbox that reports no steps", () => {
    renderOverview({});
    expect(fact("settings")).toBeNull();
  });

  it("never reads a suspended sandbox's own host, and says its failed setup", () => {
    renderOverview({ state: "suspended", guestConfigured: false });
    expect(fact("settings")).toBe("Didn't apply");
    expect(mocks.settingsStatus).toHaveBeenCalled();
    expect(
      mocks.settingsStatus.mock.calls.filter(([sandbox]) => sandbox !== null),
    ).toEqual([]);
  });

  it("hides stale settings status while a refresh of the cached list has failed or the host went offline, then restores it while keeping Activity", () => {
    mocks.settingsItems = [{ kind: "secrets", status: "applied" }];
    const box = sandboxOf({ state: "awake", guestConfigured: false });
    const show = renderWithProviders(overview(box, null));
    expect(fact("settings")).toContain("Support reference: SBX-0520");
    expect(activityLines().join()).toContain("Created");

    mocks.listError = true;
    show(overview(box, null));
    expect(fact("settings")).toBeNull();
    expect(activityLines().join()).toContain("Created");

    mocks.listError = false;
    show(overview(box, null));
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
      renderOverview({ failureCode });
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
    destroyRequest: undefined,
    record: 1,
  };
}

function activityLines(): string[] {
  return within(screen.getByTestId("host-overview-sandbox-activity"))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

describe("sandbox Activity on the Overview", () => {
  it("lists a failed operation first, then four events newest first, and the rest on request", async () => {
    mocks.operation = failedResume();
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(6) });
    renderOverview({});
    await screen.findByRole("button", { name: "Show 2 earlier" });

    const [failure, ...events] = activityLines();
    expect(failure).toContain("Support reference: SBX-0507");
    expect(events).toHaveLength(4);
    expect(events[0]).toContain("Resumed");
    expect(events[0]).toContain("awake from then");

    fireEvent.click(screen.getByRole("button", { name: "Show 2 earlier" }));
    expect(activityLines()).toHaveLength(7);
    expect(
      screen.queryByRole("button", { name: /^Show (2 earlier|less)$/ }),
    ).toBeNull();
  });

  it("moves a keyboard's focus to the first earlier event it shows", async () => {
    mocks.operation = failedResume();
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(6) });
    renderOverview({});
    (await screen.findByRole("button", { name: "Show 2 earlier" })).focus();
    await userEvent.setup().keyboard("{Enter}");
    const group = screen.getByTestId("host-overview-sandbox-activity");
    // The failed operation, then the four events already shown.
    expect(document.activeElement).toBe(
      within(group).getAllByRole("listitem")[5],
    );
  });

  it("is absent with no history and no failed operation", () => {
    renderOverview({ state: "creating" });
    expect(screen.queryByTestId("host-overview-sandbox-activity")).toBeNull();
  });
  it("reads the ledger's History over the list's cost row, which has none", async () => {
    mocks.listCosts = {
      sandboxes: [sandboxCostFixture({ state: "awake", frozen: false })],
    };
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(2) });
    renderOverview({});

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
      renderOverview({ state: "suspended", ...owner });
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

describe("Running on the Overview", () => {
  it.each([
    ["a sandbox", () => sandboxOf({})],
    ["a computer", () => null],
  ])("counts %s's named sessions and lists three, then all", (_host, make) => {
    renderWithProviders(overview(make(), SESSIONS));
    const group = screen.getByTestId("host-overview-running");
    expect(within(group).getByText("5")).toBeDefined();
    expect(within(group).getAllByRole("listitem")).toHaveLength(3);
    fireEvent.click(within(group).getByRole("button", { name: "Show all 5" }));
    expect(within(group).getAllByRole("listitem")).toHaveLength(5);
    expect(
      within(group).queryByRole("button", { name: /^Show (all 5|less)$/ }),
    ).toBeNull();
  });

  it("moves a keyboard's focus to the first session it adds", async () => {
    renderWithProviders(overview(null, SESSIONS));
    const group = screen.getByTestId("host-overview-running");
    within(group).getByRole("button", { name: "Show all 5" }).focus();
    await userEvent.setup().keyboard("{Enter}");
    expect(document.activeElement).toBe(
      within(group).getAllByRole("listitem")[3],
    );
  });

  it.each([
    null,
    { agents: [agentSessionFixture({ name: null })], terminals: [] },
  ])("is absent with no named session (%o)", (sessions) => {
    renderWithProviders(overview(null, sessions));
    expect(screen.queryByTestId("host-overview-running")).toBeNull();
  });
});

describe("order of the Overview", () => {
  it.each([
    [
      "a sandbox",
      () => sandboxOf({}),
      [
        "host-overview-sandbox-facts",
        "host-overview-running",
        "host-overview-sandbox-activity",
        "host-overview-core-card",
        "host-settings-link-providers",
        "sandbox-card-cost",
        "host-overview-installation-section",
      ],
    ],
    [
      "a computer",
      () => null,
      [
        "host-overview-running",
        "host-overview-core-card",
        "host-settings-link-providers",
        "host-overview-installation-section",
      ],
    ],
  ])("puts what is on %s before its settings", async (_host, make, groups) => {
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger(2) });
    renderWithProviders(overview(make(), SESSIONS));
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId((id) => groups.includes(id))
          .map((group) => group.dataset.testid),
      ).toEqual(groups),
    );
  });
});

function headerMenu(overrides: Partial<SandboxSummary>): ReactNode {
  return headerMenuOf(sandboxOf(overrides));
}

function headerMenuOf(sandbox: HostScopeSandbox): ReactNode {
  return (
    <SandboxHeaderActions
      hostName="build-box"
      sandbox={sandbox}
      onDestroyed={null}
      renderActions={(primary, menuItems) => (
        <>
          {primary}
          <DropdownMenu modal={false} open>
            <DropdownMenuTrigger asChild>
              <button type="button">More</button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>{menuItems}</DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    />
  );
}

function renderMenu(overrides: Partial<SandboxSummary>): void {
  renderWithProviders(headerMenu(overrides));
}

describe("sandbox header menu", () => {
  it("keeps an agent's sandbox after a confirmation", async () => {
    renderMenu({ burst: true });
    fireEvent.click(screen.getByTestId("sandbox-card-keep"));
    expect(await screen.findByTestId("sandbox-confirm-keep")).toBeDefined();
  });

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
        hostName="build-box"
        sandbox={sandboxOf({
          state: "starting",
          capacityWaitSupported: true,
          wakeOperationId: operationId,
          capacityWait: { operationId, since: DAY },
        })}
        onDestroyed={null}
        renderActions={null}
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
        hostName="build-box"
        sandbox={sandboxOf({ kind: "automation" })}
        onDestroyed={null}
        renderActions={null}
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
  const personalOnTeamComputer: ConfigurationSource = {
    kind: "pool",
    configuration: "personal",
    environmentId: "env-personal",
    roomId: "room-personal",
    providerHandle: null,
    effectiveRole: "owner",
    transportReadOnly: true,
  };

  function off(element: HTMLElement): boolean {
    return (
      element.hasAttribute("disabled") || element.hasAttribute("data-disabled")
    );
  }

  it.each([
    {
      who: "the person's own sandbox on Personal while the window is on a team's computer",
      source: personalOnTeamComputer,
      ownerKind: "user",
      configurationLocked: false,
    },
    {
      who: "a team's sandbox for a member with the viewer role",
      source: teamConfigSource("viewer"),
      ownerKind: "team",
      configurationLocked: true,
    },
    {
      who: "a team's sandbox for an admin",
      source: teamConfigSource("admin"),
      ownerKind: "team",
      configurationLocked: false,
    },
  ] as const)(
    "locks Change and Keep and nothing else on $who",
    ({ source, ownerKind, configurationLocked }) => {
      const sandbox = sandboxOwnedBy(ownerKind, { burst: true });
      renderWithProviders(
        <ConfigurationSourceContext.Provider value={source}>
          {overview(sandbox, null)}
          {headerMenuOf(sandbox)}
        </ConfigurationSourceContext.Provider>,
      );
      expect(
        off(screen.getByRole("button", { name: "Change when idle" })),
      ).toBe(configurationLocked);
      expect(off(screen.getByTestId("sandbox-card-keep"))).toBe(
        configurationLocked,
      );
      for (const verb of ["suspend", "destroy"]) {
        expect(off(screen.getByTestId(`sandbox-card-${verb}`))).toBe(false);
      }
    },
  );
});
