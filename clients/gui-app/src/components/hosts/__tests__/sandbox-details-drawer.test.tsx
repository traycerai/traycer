import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render as renderTestingLibrary,
  screen,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { SandboxDetailsDrawerHost } from "@/components/hosts/sandbox-details-drawer";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import { offlineSandboxHost } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useSetupAfter } from "@/hooks/sandboxes/use-sandbox-setup-held";
import type {
  SandboxCost,
  SandboxHistoryEntry,
  SandboxSummary,
  SandboxListResponse,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { formatSandboxDate } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxRowOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import type {
  SandboxControlFailure,
  SandboxCostFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { SANDBOX_FIRST_BOOT_FAILURE_COPIES } from "@/lib/sandboxes/__tests__/sandbox-first-boot-failure-copies";
import { SANDBOX_LIST_FAILED } from "@/lib/sandboxes/sandbox-strings";
import {
  closeSandboxDetails,
  openSandboxDetails,
} from "@/stores/sandboxes/sandbox-details-store";
import { useAuthStore } from "@/stores/auth/auth-store";

interface ListFixture {
  data: SandboxListResponse | undefined;
  refreshFailed: boolean;
  refetch: Mock<() => Promise<void>>;
  operation: SandboxRowOperation | null;
}

const list = vi.hoisted((): ListFixture => ({
  data: undefined,
  refreshFailed: false,
  refetch: vi.fn(() => Promise.resolve()),
  operation: null,
}));

const mocks = vi.hoisted(() => {
  const getSandboxCost =
    vi.fn<(sandboxId: string) => Promise<SandboxCostFetchResult>>();
  return { getSandboxCost, auth: { getSandboxCost } };
});
const costs = vi.hoisted((): { current: UserSandboxCost | null } => ({
  current: null,
}));

// The list read failed: no data, and the query says so.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: list.data,
    isError: list.data === undefined || list.refreshFailed,
    isFetching: false,
    refetch: list.refetch,
  }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: costs.current }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: mocks.auth }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-configurations")
      >();
    return {
      ...actual,
      useSandboxConfigurations: () => ({
        configurations: [{ kind: "personal" as const }],
        teamEnvironmentIds: new Set<string>(),
        complete: true,
        personalEnvironmentId: null,
      }),
      useSandboxWakeString: () => null,
    };
  },
);
vi.mock("@/hooks/sandboxes/use-sandbox-operation", () => ({
  useSandboxOperation: () => list.operation,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-settings-status", () => ({
  useSandboxSettingsStatus: () => ({ data: undefined }),
}));
afterEach(() => {
  act(() => {
    closeSandboxDetails();
  });
  cleanup();
  list.data = undefined;
  list.refreshFailed = false;
  list.operation = null;
  useSetupAfter.setState(new Map(), true);
  costs.current = null;
  mocks.getSandboxCost.mockReset();
  useAuthStore.setState({ status: "signed-out" });
});

function sandboxCostFixture(
  sandboxId: string,
  overrides: Partial<SandboxCost>,
): SandboxCost {
  return {
    sandboxId,
    currentRateMillicreditsPerHour: 0,
    state: "awake",
    frozen: false,
    charged: {
      computeMillicredits: 0,
      storageMillicredits: 0,
      sinceCreatedAt: 1_791_000_000_000,
    },
    pendingMillicredits: 0,
    segments: [],
    todayMillicredits: 0,
    todayAwakeMs: null,
    history: [],
    keptFilesMillicredits: null,
    ...overrides,
  };
}

function setEmptyListCostRow(sandboxId: string): void {
  costs.current = {
    sandboxes: [sandboxCostFixture(sandboxId, { history: [], segments: [] })],
    awakeBurnMillicreditsPerHour: 0,
    todayYoursMillicredits: 0,
    todayByEnvironment: [],
  };
}

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return renderTestingLibrary(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </RunnerHostProvider>,
  );
}

type CreditRefusal = Extract<
  SandboxControlFailure,
  { readonly kind: "refused" }
>;

describe("<SandboxDetailsDrawerHost />", () => {
  it("prefers this sandbox's ledger History over the empty list-row timeline", async () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-ledger-history",
      state: "awake",
    });
    const ledger = sandboxCostFixture(summary.id, {
      history: [
        {
          at: 1_791_000_000_000,
          fromState: "suspended",
          state: "awake",
          cause: "resume",
          outcomeCause: "resume",
          outcomeDetail: null,
          actor: null,
          gesture: null,
          untilAt: null,
          millicredits: 0,
        },
      ],
    });
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger });
    useAuthStore.setState({ status: "signed-in" });
    list.data = { sandboxes: [summary] };
    setEmptyListCostRow(summary.id);
    render(<SandboxDetailsDrawerHost />);

    act(() => {
      openSandboxDetails(summary.id);
    });

    const history = screen.getByRole("region", { name: "History" });
    expect(await within(history).findByText(/Resumed/)).toBeTruthy();
    expect(history.textContent).toContain("awake from then");
    expect(mocks.getSandboxCost).toHaveBeenCalledWith(summary.id);
  });

  describe("the History a ledger reads as", () => {
    // Local times, so the dates read the same in any zone.
    const local = (hours: number, minutes: number): number =>
      new Date(2026, 9, 25, hours, minutes).getTime();
    const date = (hours: number, minutes: number): string =>
      formatSandboxDate(local(hours, minutes), true);
    const entry = (
      from: [number, number],
      until: [number, number] | null,
      overrides: Partial<SandboxHistoryEntry>,
    ): SandboxHistoryEntry => ({
      ...sandboxOperationFixture({ at: local(...from), state: "awake" }),
      untilAt: until === null ? null : local(...until),
      millicredits: 0,
      ...overrides,
    });

    /** The drawer's History lines for an awake sandbox once `history` is read. */
    async function ledgerLines(
      sandboxId: string,
      history: readonly SandboxHistoryEntry[],
    ): Promise<(string | null)[]> {
      const summary = sandboxSummaryFixture({ id: sandboxId, state: "awake" });
      mocks.getSandboxCost.mockResolvedValue({
        kind: "ok",
        cost: sandboxCostFixture(sandboxId, { history }),
      });
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u-me", username: "me" },
      });
      list.data = { sandboxes: [summary] };
      setEmptyListCostRow(sandboxId);
      render(<SandboxDetailsDrawerHost />);

      act(() => {
        openSandboxDetails(sandboxId);
      });

      const region = screen.getByRole("region", { name: "History" });
      // Only the ledger's lines say "from then" here: the drawer has read it.
      await within(region).findByText(/awake from then/);
      return within(region)
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    }

    it("shows the History a person saw: a refused Suspend is no Resumed line", async () => {
      expect(
        await ledgerLines("sbx-refused-suspend", [
          entry([12, 33], [12, 40], {
            fromState: "creating",
            millicredits: 20,
          }),
          entry([12, 40], [12, 48], {
            outcomeDetail: "busy",
            millicredits: 10,
          }),
          entry([12, 48], [12, 50], { state: "suspended", millicredits: 3 }),
          entry([12, 50], [12, 54], {
            fromState: "suspended",
            cause: "wake",
            outcomeCause: "wake",
            millicredits: 4,
          }),
          entry([12, 54], null, { outcomeDetail: "busy", millicredits: 2 }),
        ]),
      ).toEqual([
        `${date(12, 33)} · Created by you · awake until ${date(12, 48)} · $0.03`,
        `${date(12, 48)} · Suspended by you until ${date(12, 50)} · under $0.01`,
        `${date(12, 50)} · Resumed by you · awake from then`,
      ]);
    });

    it.each([
      { rest: "suspended", word: "Suspended", woke: "Resumed" },
      { rest: "stopped", word: "Stopped", woke: "Started" },
      // History names any wake from released, as from suspended, "Resumed".
      { rest: "released", word: "Released", woke: "Resumed" },
    ] as const)(
      "says $word after a failed wake for a wake that failed back to $rest, with no actor or charge, and one $word span",
      async ({ rest, word, woke }) => {
        expect(
          await ledgerLines(`sbx-failed-wake-${rest}`, [
            entry([12, 33], [12, 40], {
              fromState: "creating",
              millicredits: 20,
            }),
            entry([12, 40], [12, 54], { state: rest, millicredits: 5 }),
            entry([12, 54], [12, 58], {
              fromState: rest,
              state: rest,
              cause: "wake",
              outcomeCause: "failure",
              millicredits: 5,
            }),
            entry([12, 58], null, {
              fromState: rest,
              cause: "wake",
              outcomeCause: "wake",
            }),
          ]),
        ).toEqual([
          `${date(12, 33)} · Created by you · awake until ${date(12, 40)} · $0.02`,
          `${date(12, 40)} · ${word} by you until ${date(12, 58)} · $0.01`,
          `${date(12, 54)} · ${word} after a failed wake`,
          `${date(12, 58)} · ${woke} by you · awake from then`,
        ]);
      },
    );

    it.each([
      { name: "the provider lost it", detail: "provider-lost" },
      { name: "guard: its node was deleted", detail: "node-deleted" },
    ])(
      "says Stopped unexpectedly, with its own span and cost, when $name",
      async ({ detail }) => {
        expect(
          await ledgerLines(`sbx-stopped-${detail}`, [
            entry([12, 33], [12, 40], {
              fromState: "creating",
              millicredits: 20,
            }),
            entry([12, 40], [12, 54], { state: "suspended", millicredits: 5 }),
            entry([12, 54], [12, 58], {
              fromState: "suspended",
              state: "stopped",
              cause: "failure",
              outcomeCause: "failure",
              outcomeDetail: detail,
              actor: null,
              millicredits: 5,
            }),
            entry([12, 58], null, {
              fromState: "stopped",
              cause: "wake",
              outcomeCause: "wake",
            }),
          ]),
        ).toEqual([
          `${date(12, 33)} · Created by you · awake until ${date(12, 40)} · $0.02`,
          `${date(12, 40)} · Suspended by you until ${date(12, 54)} · under $0.01`,
          `${date(12, 54)} · Stopped unexpectedly until ${date(12, 58)} · under $0.01`,
          `${date(12, 58)} · Started by you · awake from then`,
        ]);
      },
    );
  });

  it("names a pressed Suspend, never idle, before and after the ledger answers", async () => {
    const restedAt = new Date(2026, 9, 25, 12, 48).getTime();
    const pressed = sandboxOperationFixture({
      at: restedAt,
      fromState: "awake",
      state: "suspended",
      cause: "verb",
      outcomeCause: "verb",
      actor: { userId: "u-me", displayName: "Me" },
    });
    const summary = sandboxSummaryFixture({
      id: "sbx-pressed-suspend",
      state: "suspended",
      restingSince: restedAt,
      operation: pressed,
    });
    let answer: (result: SandboxCostFetchResult) => void = () => {};
    mocks.getSandboxCost.mockReturnValue(
      new Promise<SandboxCostFetchResult>((resolve) => {
        answer = resolve;
      }),
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-me", username: "me" },
    });
    list.data = { sandboxes: [summary] };
    costs.current = null;
    render(<SandboxDetailsDrawerHost />);

    act(() => {
      openSandboxDetails(summary.id);
    });

    const history = screen.getByRole("region", { name: "History" });
    const suspended = `${formatSandboxDate(restedAt, true)} · Suspended by you · resting from then`;
    expect(history.textContent).toContain(suspended);
    expect(history.textContent).not.toMatch(/idle/i);

    answer({
      kind: "ok",
      cost: sandboxCostFixture(summary.id, {
        state: "suspended",
        history: [
          {
            ...sandboxOperationFixture({
              at: restedAt - 600_000,
              fromState: "creating",
              state: "awake",
            }),
            untilAt: restedAt,
            millicredits: 20,
          },
          { ...pressed, untilAt: null, millicredits: 0 },
        ],
      }),
    });
    // Only the ledger's Created line says until when it was awake.
    await within(history).findByText(/Created by you · awake until/);
    expect(history.textContent).toContain(suspended);
    expect(history.textContent).not.toMatch(/idle/i);
  });

  it("prefers ledger segments when its History is empty like the list row", async () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-ledger-segments",
      state: "awake",
    });
    const ledger = sandboxCostFixture(summary.id, {
      segments: [
        {
          state: "awake",
          fromAt: 1_791_000_000_000,
          toAt: 1_791_000_060_000,
          millicredits: 12,
        },
      ],
    });
    mocks.getSandboxCost.mockResolvedValue({ kind: "ok", cost: ledger });
    useAuthStore.setState({ status: "signed-in" });
    list.data = { sandboxes: [summary] };
    setEmptyListCostRow(summary.id);
    render(<SandboxDetailsDrawerHost />);

    act(() => {
      openSandboxDetails(summary.id);
    });

    const history = screen.getByRole("region", { name: "History" });
    expect(await within(history).findByText(/Awake/)).toBeTruthy();
    expect(history.textContent).toContain("$0.01");
    expect(mocks.getSandboxCost).toHaveBeenCalledWith(summary.id);
  });

  it("does not request a sandbox ledger while the drawer is closed", () => {
    const summary = sandboxSummaryFixture({ id: "sbx-closed-details" });
    list.data = { sandboxes: [summary] };
    useAuthStore.setState({ status: "signed-in" });

    render(<SandboxDetailsDrawerHost />);

    expect(mocks.getSandboxCost).not.toHaveBeenCalled();
  });

  it("does not call an unresolved frozen refusal Personal's", () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-unknown-frozen",
      state: "suspended",
      frozen: true,
      environmentId: null,
      createdBy: null,
    });
    list.data = { sandboxes: [summary] };
    list.operation = {
      kind: "failed",
      verb: "resume",
      error: new SandboxOperationError(refusal(402, "sandbox_frozen")),
      code: "sandbox_frozen",
      reference: "SBX-UNKNOWN",
      destroyRequest: undefined,
    };

    render(<SandboxDetailsDrawerHost />);
    act(() => {
      openSandboxDetails(summary.id);
    });

    const history = screen.getByRole("region", { name: "History" });
    expect(
      within(history).getByText("This sandbox is out of credits."),
    ).toBeTruthy();
    expect(history.textContent).not.toContain("Add credits to wake it.");
  });

  describe("a failed wake's credit refusal, by whose sandbox it is", () => {
    const PERSONAL_ENV = "env-personal";
    const NEUTRAL = "Not enough credits to wake this sandbox for an hour.";

    function openCreditRefusal(
      row: { readonly ownerKnown: boolean },
      failure: Partial<CreditRefusal>,
    ): HTMLElement {
      const summary = sandboxSummaryFixture({
        id: "sbx-credit-refusal",
        state: "suspended",
        environmentId: row.ownerKnown ? PERSONAL_ENV : null,
        createdBy: null,
      });
      list.data = { sandboxes: [summary] };
      list.operation = {
        kind: "failed",
        verb: "resume",
        error: new SandboxOperationError({
          ...refusal(402, "insufficient_credit"),
          reason: "denied",
          shortfallMc: 210,
          ...failure,
        }),
        code: "insufficient_credit",
        reference: "SBX-CREDIT",
        destroyRequest: undefined,
      };
      render(<SandboxDetailsDrawerHost />);
      act(() => {
        openSandboxDetails(summary.id);
      });
      return screen.getByRole("region", { name: "History" });
    }

    it.each([
      ["a personal pot", { creditSource: "personal" as const }],
      ["no pot named", { creditSource: null }],
      [
        "a member's team allowance",
        { creditSource: "team-allowance" as const },
      ],
    ])(
      "tells no amount as the person's own while the owner is not known: %s",
      (_pot, failure) => {
        const history = openCreditRefusal({ ownerKnown: false }, failure);

        expect(within(history).getByText(NEUTRAL)).toBeTruthy();
        expect(history.textContent).not.toContain("$0.21");
        expect(history.textContent).not.toContain("Your credits");
        expect(history.textContent).not.toContain("allowance");
      },
    );

    it("keeps the team's own sentence for the team's pot while the owner is not known", () => {
      const history = openCreditRefusal(
        { ownerKnown: false },
        { creditSource: "team" },
      );

      expect(
        within(history).getByText(
          "The team's credits don't cover an hour of this sandbox.",
        ),
      ).toBeTruthy();
      expect(history.textContent).not.toContain(NEUTRAL);
    });

    it.each([
      {
        reason: "unverified",
        expected:
          "Traycer couldn't confirm your credit balance. Try again in a moment.",
      },
      {
        reason: "unsupported-subscription",
        expected: "Your plan doesn't include sandboxes.",
      },
    ])(
      "keeps the $reason refusal sentence while the owner is not known",
      ({ reason, expected }) => {
        const history = openCreditRefusal(
          { ownerKnown: false },
          { creditSource: "personal", reason },
        );

        expect(within(history).getByText(expected)).toBeTruthy();
        expect(history.textContent).not.toContain(NEUTRAL);
      },
    );

    it("tells the person's own amount when the row is the person's own", () => {
      const history = openCreditRefusal(
        { ownerKnown: true },
        { creditSource: "personal" },
      );

      expect(
        within(history).getByText(
          "Your credits don't cover an hour of this sandbox. Add $0.21 and try again.",
        ),
      ).toBeTruthy();
      expect(history.textContent).not.toContain(NEUTRAL);
    });
  });

  it("says a failed list read failed and reads it again on Retry, instead of loading for ever", () => {
    render(<SandboxDetailsDrawerHost />);
    act(() => {
      openSandboxDetails("sbx-1");
    });

    expect(screen.getByText(SANDBOX_LIST_FAILED)).toBeDefined();
    expect(screen.queryByText("Loading this sandbox's details…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(list.refetch).toHaveBeenCalledTimes(1);
  });

  it.each<{
    verb: "resume" | "start" | "stop";
    state: SandboxSummary["state"];
  }>([
    { verb: "resume", state: "suspended" },
    { verb: "start", state: "stopped" },
    { verb: "stop", state: "destroyed" },
  ])(
    "reports a failed $verb in $state without promising recovery",
    ({ verb, state }) => {
      const summary = sandboxSummaryFixture({
        id: "sbx-operation-failure",
        displayName: "Sandbox action fixture",
        state,
      });
      list.data = { sandboxes: [summary] };
      list.operation = {
        kind: "failed",
        verb,
        error: new SandboxOperationError(refusal(502, "provider_failed")),
        code: "provider_failed",
        reference: verb === "resume" ? "SBX-0507" : "SBX-0508",
        destroyRequest: undefined,
      };

      render(<SandboxDetailsDrawerHost />);
      act(() => {
        openSandboxDetails(summary.id);
      });

      const failure = screen.getByTestId("sandbox-details-operation-failure");
      expect(
        within(failure).getByText("Couldn't complete the sandbox action."),
      ).toBeDefined();
      expect(failure.textContent).not.toMatch(/destroy|try again/i);
    },
  );

  it("shows the start capacity refusal through the sandbox action", () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-operation-failure",
      displayName: "Sandbox action fixture",
      state: "stopped",
    });
    list.data = { sandboxes: [summary] };
    const failure = {
      ...refusal(502, "provider_failed"),
      failureCode: "start:firecracker-node-slot-unavailable",
    };
    list.operation = {
      kind: "failed",
      verb: "start",
      error: new SandboxOperationError(failure),
      code: "provider_failed",
      reference: "SBX-0508",
      destroyRequest: undefined,
    };

    render(<SandboxDetailsDrawerHost />);
    act(() => {
      openSandboxDetails(summary.id);
    });

    const operation = screen.getByTestId("sandbox-details-operation-failure");
    expect(operation.textContent).toContain(
      "No room to start this sandbox right now. Try again in a few minutes.",
    );
  });

  it("shows the resume capacity refusal through the sandbox action", () => {
    const summary = sandboxSummaryFixture({
      id: "sbx-operation-failure",
      displayName: "Sandbox action fixture",
      state: "suspended",
    });
    list.data = { sandboxes: [summary] };
    const failure = {
      ...refusal(502, "provider_failed"),
      failureCode: "resume:firecracker-node-slot-unavailable",
    };
    list.operation = {
      kind: "failed",
      verb: "resume",
      error: new SandboxOperationError(failure),
      code: "provider_failed",
      reference: "SBX-0507",
      destroyRequest: undefined,
    };

    render(<SandboxDetailsDrawerHost />);
    act(() => {
      openSandboxDetails(summary.id);
    });

    expect(
      screen.getByTestId("sandbox-details-operation-failure").textContent,
    ).toContain(
      "No room to start this sandbox right now. Try again in a few minutes.",
    );
  });

  it("keeps lifecycle details and setup diagnostics available in the drawer", () => {
    const summary: SandboxSummary = sandboxSummaryFixture({
      id: "sbx-details",
      displayName: "Sandbox details fixture",
      state: "awake",
      burst: true,
      guestConfigured: false,
      createdByAgentId: "agent-planner",
      createdByAgentName: "Planner",
      createdByTaskTitle: "Sandbox setup",
    });
    const startedByAgent = sandboxSummaryFixture({
      id: "sbx-started-by-agent",
      displayName: "Kept agent sandbox",
      state: "awake",
      environmentId: "env-personal",
      burst: false,
      createdByAgentId: "agent-planner",
      createdByAgentName: "Planner",
    });
    list.data = { sandboxes: [summary, startedByAgent] };
    render(<SandboxDetailsDrawerHost />);
    act(() => {
      openSandboxDetails(summary.id);
    });

    const status = screen.getByTestId("sandbox-details-status");
    expect(within(status).queryByText("Created by")).toBeNull();
    expect(within(status).queryByText("For task")).toBeNull();
    expect(within(status).getByText("Started by")).toBeTruthy();
    expect(within(status).getByText("An agent")).toBeTruthy();
    expect(within(status).getByText("State")).toBeTruthy();
    expect(within(status).getByText("Awake")).toBeTruthy();
    expect(within(status).getByText("suspends after 10 idle min")).toBeTruthy();
    const history = screen.getByTestId("sandbox-details-history");
    expect(history.textContent).toContain("Created");
    expect(history.textContent).toContain("by an agent");
    expect(
      screen.getByRole("region", { name: "Settings delivery" }).textContent,
    ).toBe(
      "Settings deliverySandbox setup did not apply.Support reference: SBX-0520",
    );

    act(() => {
      openSandboxDetails(startedByAgent.id);
    });
    const kept = screen.getByTestId("sandbox-details-status");
    expect(within(kept).getByText("Started by")).toBeTruthy();
    expect(within(kept).getByText("you")).toBeTruthy();
    expect(within(kept).queryByText("Planner")).toBeNull();
    expect(within(kept).queryByText("For task")).toBeNull();
    expect(within(kept).queryByText("Created by")).toBeNull();
  });

  it.each([null, "boot-timeout", "stop:provider-error"])(
    "gives a failed setup build's sandbox its build lifetime (%s)",
    (failureCode) => {
      const build = sandboxSummaryFixture({
        id: "sbx-build",
        state: "failed",
        burst: true,
        setupBuild: true,
        failureCode,
      });
      const ordinary = { ...build, id: "sbx-ordinary", setupBuild: false };
      list.data = { sandboxes: [build, ordinary] };
      render(<SandboxDetailsDrawerHost />);
      act(() => {
        openSandboxDetails(build.id);
      });
      expect(
        within(screen.getByTestId("sandbox-details-status")).getByText(
          "removed when the setup build ends",
        ),
      ).toBeTruthy();
      act(() => {
        openSandboxDetails(ordinary.id);
      });
      expect(
        within(screen.getByTestId("sandbox-details-status")).getByText(
          "destroys itself after 10 idle min",
        ),
      ).toBeTruthy();
    },
  );

  it.each([
    {
      kind: "a setup build's",
      overrides: { setupBuild: true, destroyAfterRestingMinutes: null },
      idle: "removed when the setup build ends",
      resting: null,
    },
    {
      kind: "a kept setup build's",
      overrides: {
        burst: false,
        setupBuild: true,
        destroyAfterRestingMinutes: null,
      },
      idle: "removed when the setup build ends",
      resting: null,
    },
    {
      kind: "an agent's with no resting period",
      overrides: { setupBuild: false, destroyAfterRestingMinutes: null },
      idle: "suspends after 10 idle min",
      resting: "kept until you destroy it",
    },
    {
      kind: "an agent's with a resting period",
      overrides: { setupBuild: false, destroyAfterRestingMinutes: 7 * 24 * 60 },
      idle: "suspends after 10 idle min",
      resting: "destroyed after 7 days",
    },
    {
      kind: "an agent's whose server reports neither",
      overrides: { destroyAfterRestingMinutes: null },
      idle: "suspends after 10 idle min",
      resting: null,
    },
  ] as const)(
    "shows $kind sandbox's Idle and Suspended or stopped rows",
    ({ overrides, idle, resting }) => {
      const summary = sandboxSummaryFixture({
        state: "awake",
        burst: true,
        ...overrides,
      });
      list.data = { sandboxes: [summary] };
      render(<SandboxDetailsDrawerHost />);
      act(() => {
        openSandboxDetails(summary.id);
      });

      const status = screen.getByTestId("sandbox-details-status");
      expect(within(status).getByText(idle)).toBeTruthy();
      if (resting === null) {
        expect(
          within(status).queryByText("Suspended or stopped for"),
        ).toBeNull();
      } else {
        expect(
          within(status).getByText("Suspended or stopped for"),
        ).toBeTruthy();
        expect(within(status).getByText(resting)).toBeTruthy();
      }
    },
  );

  it("hides stale setup status and delivery while a refresh of the cached list has failed, then restores them", () => {
    const summary = sandboxSummaryFixture({
      state: "awake",
      guestConfigured: false,
    });
    list.data = { sandboxes: [summary] };
    render(<SandboxDetailsDrawerHost />);
    act(() => openSandboxDetails(summary.id));
    expect(screen.getByTestId("sandbox-details-status").textContent).toContain(
      "didn't apply",
    );

    // The mocked list hook reads this on each render; reopening renders again.
    list.refreshFailed = true;
    act(() => closeSandboxDetails());
    act(() => openSandboxDetails(summary.id));
    const status = screen.getByTestId("sandbox-details-status");
    expect(status.textContent).toContain("Awake");
    expect(status.textContent).not.toContain("didn't apply");
    expect(
      screen.queryByRole("region", { name: "Settings delivery" }),
    ).toBeNull();
    expect(screen.getByTestId("sandbox-details-history").textContent).toContain(
      "Created",
    );

    list.refreshFailed = false;
    act(() => closeSandboxDetails());
    act(() => openSandboxDetails(summary.id));
    expect(screen.getByTestId("sandbox-details-status").textContent).toContain(
      "didn't apply",
    );
    expect(
      screen.getByRole("region", { name: "Settings delivery" }),
    ).toBeTruthy();
  });

  it("hides stale setup status, delivery, and diagnostics while keeping lifecycle history", () => {
    const summary = sandboxSummaryFixture({
      state: "awake",
      guestConfigured: false,
    });
    list.data = { sandboxes: [summary] };
    render(<SandboxDetailsDrawerHost />);
    act(() => openSandboxDetails(summary.id));

    expect(screen.getByTestId("sandbox-details-status").textContent).toContain(
      "didn't apply",
    );
    expect(
      screen.getByRole("region", { name: "Settings delivery" }),
    ).toBeTruthy();
    act(() => {
      observeSandboxSetup([offlineSandboxHost(summary.hostId)], new Set());
    });

    const status = screen.getByTestId("sandbox-details-status");
    expect(status.textContent).toContain("Awake");
    expect(status.textContent).not.toContain("didn't apply");
    expect(status.textContent).not.toContain("SBX-0520");
    expect(
      screen.queryByRole("region", { name: "Settings delivery" }),
    ).toBeNull();
    expect(screen.getByTestId("sandbox-details-history").textContent).toContain(
      "Created",
    );
  });

  it.each(SANDBOX_FIRST_BOOT_FAILURE_COPIES)(
    "shows the %s failure reason in Details",
    (stage, explanation) => {
      const summary = sandboxSummaryFixture({
        state: "failed",
        failureCode: stage,
      });
      list.data = { sandboxes: [summary] };
      render(<SandboxDetailsDrawerHost />);
      act(() => {
        openSandboxDetails(summary.id);
      });

      const status = screen.getByTestId("sandbox-details-status");
      expect(status.textContent).toContain(explanation);
      expect(status.textContent).not.toContain(stage);
    },
  );

  it.each([null, "future-stage:failure-detail"] as const)(
    "keeps the generic failed-start sentence for an unknown category (%s)",
    (failureCode) => {
      const summary = sandboxSummaryFixture({ state: "failed", failureCode });
      list.data = { sandboxes: [summary] };
      render(<SandboxDetailsDrawerHost />);
      act(() => {
        openSandboxDetails(summary.id);
      });

      const failed = within(
        screen.getByTestId("sandbox-details-status"),
      ).getByText("Failed to start");
      expect(failed).toBeTruthy();
      if (failureCode !== null) {
        expect(
          screen.getByTestId("sandbox-details-status").textContent,
        ).not.toContain(failureCode);
      }
    },
  );
});
