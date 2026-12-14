import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render as renderTestingLibrary,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { SandboxDetailsDrawerHost } from "@/components/hosts/sandbox-details-drawer";
import type {
  SandboxCost,
  SandboxSummary,
  SandboxListResponse,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxRowOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import type {
  SandboxControlFailure,
  SandboxCostFetchResult,
  SandboxFetchResult,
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
  refetch: Mock<() => Promise<void>>;
  operation: SandboxRowOperation | null;
}

const list = vi.hoisted((): ListFixture => ({
  data: undefined,
  refetch: vi.fn(() => Promise.resolve()),
  operation: null,
}));

const mocks = vi.hoisted(() => {
  const getSandboxCost =
    vi.fn<(sandboxId: string) => Promise<SandboxCostFetchResult>>();
  const getSandbox =
    vi.fn<(sandboxId: string) => Promise<SandboxFetchResult>>();
  return { getSandboxCost, getSandbox, auth: { getSandboxCost, getSandbox } };
});
const costs = vi.hoisted((): { current: UserSandboxCost | null } => ({
  current: null,
}));

// The list read failed: no data, and the query says so.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: list.data,
    isError: list.data === undefined,
    isFetching: false,
    refetch: list.refetch,
  }),
  useSandboxRecheck: () => ({
    ended: false,
    checkAgain: () => Promise.resolve(),
  }),
  useSandboxSnapshot: () => ({ data: list.data }),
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
  list.operation = null;
  costs.current = null;
  mocks.getSandboxCost.mockReset();
  mocks.getSandbox.mockReset();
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
          evidence: null,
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

  it("leaves a held Destroy's entry to Status while the row names no evidence", async () => {
    const at = 1_791_000_000_000;
    const summary = sandboxSummaryFixture({
      id: "sbx-held-destroy",
      displayName: "build-box",
      state: "destroying",
      operation: sandboxOperationFixture({
        at,
        fromState: "awake",
        state: "destroying",
      }),
    });
    const ledger = sandboxCostFixture(summary.id, {
      history: [
        {
          at,
          fromState: "awake",
          state: "destroying",
          cause: "verb",
          outcomeCause: "verb",
          outcomeDetail: null,
          evidence: null,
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
    list.operation = {
      kind: "evidence",
      verb: "destroy",
      result: "unproved",
      cause: null,
      retry: null,
    };
    setEmptyListCostRow(summary.id);
    render(<SandboxDetailsDrawerHost />);

    act(() => {
      openSandboxDetails(summary.id);
    });

    const status = screen.getByRole("region", { name: "Status" });
    expect(within(status).getByRole("alert").textContent).toContain(
      "We can't confirm whether build-box was deleted yet.",
    );
    const history = screen.getByRole("region", { name: "History" });
    // The ledger replaces the list row's timeline once it is read.
    expect(history.textContent).toContain("Created");
    await waitFor(() => expect(history.textContent).not.toContain("Created"));
    expect(history.textContent).not.toContain("Destroyed");
  });

  describe("a sandbox the list omits, with nothing held", () => {
    function openOmitted(answer: SandboxFetchResult): HTMLElement {
      mocks.getSandbox.mockResolvedValue(answer);
      mocks.getSandboxCost.mockResolvedValue({ kind: "unauthorized" });
      useAuthStore.setState({ status: "signed-in" });
      list.data = { sandboxes: [] };
      render(<SandboxDetailsDrawerHost />);
      act(() => {
        openSandboxDetails("sbx-omitted");
      });
      return screen.getByTestId("sandbox-details-drawer");
    }

    it.each([
      { read: "a 404", answer: refusal(404, "not_found") },
      {
        read: "a destroyed row",
        answer: {
          kind: "ok",
          sandbox: sandboxSummaryFixture({
            id: "sbx-omitted",
            state: "destroyed",
          }),
        },
      },
    ] as const)(
      "says it was destroyed only once its own read answers $read",
      async ({ answer }) => {
        const drawer = openOmitted(answer);
        expect(within(drawer).queryByText(/it was destroyed/)).toBeNull();

        expect(
          await within(drawer).findByText(
            "This sandbox is no longer listed: it was destroyed.",
          ),
        ).toBeTruthy();
        expect(mocks.getSandbox).toHaveBeenCalledWith("sbx-omitted");
      },
    );

    it("shows the row as its own read last answered it", async () => {
      const drawer = openOmitted({
        kind: "ok",
        sandbox: sandboxSummaryFixture({
          id: "sbx-omitted",
          displayName: "build-box",
          state: "suspended",
        }),
      });

      expect(await within(drawer).findByText("build-box")).toBeTruthy();
      expect(within(drawer).queryByText(/it was destroyed/)).toBeNull();
    });

    it("cannot confirm anything when its own read fails, and offers Check again", async () => {
      const drawer = openOmitted(refusal(503, "provider_failed"));

      expect(
        await within(drawer).findByText("Cannot confirm yet"),
      ).toBeTruthy();
      expect(
        within(drawer).getByRole("button", { name: "Check again" }),
      ).toBeTruthy();
      expect(within(drawer).queryByText(/it was destroyed/)).toBeNull();
    });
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
    expect(
      within(status).getByText("destroys itself after 10 idle min"),
    ).toBeTruthy();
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
