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
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  type SandboxCost,
  type SandboxSummary,
  type SandboxListResponse,
  type UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxRowOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import type {
  SandboxControlFailure,
  SandboxCostFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxQueryKeys } from "@/lib/query-keys";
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
  return {
    getSandboxCost,
    auth: { getSandboxCost },
    warning: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  };
});
const live = vi.hoisted<{ binding: FakeSandboxBinding | null }>(() => ({
  binding: null,
}));
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      warning: mocks.warning,
      success: mocks.success,
      info: mocks.info,
      error: mocks.error,
    },
  };
});
const costs = vi.hoisted((): { current: UserSandboxCost | null } => ({
  current: null,
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...actual,
    useSandboxList: () =>
      live.binding === null
        ? {
            data: list.data,
            isError: list.data === undefined,
            isFetching: false,
            refetch: list.refetch,
          }
        : actual.useSandboxList(),
  };
});

vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: costs.current }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => live.binding ?? { auth: mocks.auth },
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
  live.binding = null;
  mocks.warning.mockClear();
  mocks.success.mockClear();
  mocks.info.mockClear();
  mocks.error.mockClear();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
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
  renderTestingLibrary(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </RunnerHostProvider>,
  );
  return client;
}

type CreditRefusal = Extract<
  SandboxControlFailure,
  { readonly kind: "refused" }
>;

const FIRST_WAIT = "b5957226-e21d-49c7-b9da-cb2162f0505b";
const NEXT_WAIT = "2eb2c9b3-c253-4df7-8758-ae43392a8447";
const OLDER_WAIT = "7c1f6f0e-4f0a-4c5e-9d63-3a1b8f2d5e90";

function waitingSandbox(operationId: string): SandboxSummary {
  return sandboxSummaryFixture({
    state: "resuming",
    wakeOperationId: operationId,
    capacityWaitSupported: true,
    capacityWait: { operationId, since: 1_791_000_010_000 },
  });
}

/** The row after Cancel took effect: A's own cancellation, at rest. */
function cancelledAtRest(): SandboxSummary {
  return sandboxSummaryFixture({
    state: "suspended",
    wakeOperationId: FIRST_WAIT,
    failureCode: SANDBOX_CAPACITY_WAIT_CANCELLED,
  });
}

function openCreatedWait(preloaded: SandboxListResponse) {
  const summary = waitingSandbox(FIRST_WAIT);
  const binding = createFakeSandboxBinding();
  const { auth } = binding;
  live.binding = binding;
  Object.assign(auth, { getSandboxCost: mocks.getSandboxCost });
  mocks.getSandboxCost.mockResolvedValue({
    kind: "ok",
    cost: sandboxCostFixture(summary.id, {}),
  });
  auth.supportsCapacityWait.mockReturnValue(true);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "ada" },
  });
  const client = render(<SandboxDetailsDrawerHost />);
  const queryKey = sandboxQueryKeys.list(auth, "user-a");
  client.setQueryDefaults(queryKey, { staleTime: Infinity });
  client.setQueryData(queryKey, preloaded);
  act(() => openSandboxDetails({ summary, listBoundary: 0 }));
  const cancel = screen.getByRole("button", { name: "Cancel" });
  return { binding, client, summary, cancel, queryKey };
}

describe("<SandboxDetailsDrawerHost />", () => {
  it("proves the just-created wait before cancelling and rereads after the write", async () => {
    const { binding, summary, cancel } = openCreatedWait({ sandboxes: [] });
    const { auth } = binding;
    auth.listSandboxes
      .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [summary] } })
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [cancelledAtRest()] },
      });
    fireEvent.click(cancel);
    await waitFor(() => expect(cancel.isConnected).toBe(false));
    expect(auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      summary.id,
      FIRST_WAIT,
    );
    expect(auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(auth.listSandboxes.mock.invocationCallOrder[0]).toBeLessThan(
      auth.cancelSandboxWake.mock.invocationCallOrder[0],
    );
    expect(auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("rereads before cancelling when the cached list holds the same row without the wait, and cancels A only once verified", async () => {
    const { binding, client, cancel, queryKey, summary } = openCreatedWait({
      sandboxes: [],
    });
    const { auth } = binding;
    client.setQueryData(queryKey, {
      sandboxes: [sandboxSummaryFixture({ state: "stopped" })],
    });
    auth.listSandboxes
      .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [summary] } })
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [cancelledAtRest()] },
      });

    fireEvent.click(cancel);
    await waitFor(() => expect(cancel.isConnected).toBe(false));

    expect(auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      summary.id,
      FIRST_WAIT,
    );
    expect(auth.listSandboxes.mock.invocationCallOrder[0]).toBeLessThan(
      auth.cancelSandboxWake.mock.invocationCallOrder[0],
    );
  });

  it("leaves a replacement wait untouched and explains that the wait changed", async () => {
    const { binding, cancel, queryKey, client, summary } = openCreatedWait({
      sandboxes: [],
    });
    const { auth } = binding;
    const older = Promise.withResolvers<SandboxListFetchResult>();
    auth.listSandboxes
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [waitingSandbox(NEXT_WAIT)] },
      });
    const priorRead = client.refetchQueries({ queryKey, exact: true });
    fireEvent.click(cancel);
    await waitFor(() => expect(cancel.isConnected).toBe(false));
    await act(async () => {
      older.resolve({ kind: "ok", response: { sandboxes: [summary] } });
      await priorRead;
    });
    expect(
      client.getQueryData<SandboxListResponse>(queryKey)?.sandboxes[0]
        .wakeOperationId,
    ).toBe(NEXT_WAIT);
    expect(mocks.warning).toHaveBeenCalledWith(
      "A different wait is active. Nothing was cancelled.",
    );
    expect(auth.cancelSandboxWake).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("shows the accepted wait over a preloaded stopped row before any read", () => {
    const { binding, cancel } = openCreatedWait({
      sandboxes: [sandboxSummaryFixture({ state: "stopped" })],
    });
    expect(cancel.isConnected).toBe(true);
    expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
  });

  it("refreshes a preloaded older wait and cancels only the verified accepted wait", async () => {
    const { binding, client, cancel, summary } = openCreatedWait({
      sandboxes: [{ ...waitingSandbox(OLDER_WAIT), displayName: "old-name" }],
    });
    const { auth } = binding;
    expect(
      screen.getByRole("heading", { name: summary.displayName }),
    ).toBeTruthy();
    expect(auth.listSandboxes).not.toHaveBeenCalled();
    auth.listSandboxes
      .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [summary] } })
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [cancelledAtRest()] },
      });

    fireEvent.click(cancel);
    await waitFor(() => expect(cancel.isConnected).toBe(false));
    await waitFor(() => expect(client.isMutating()).toBe(0));

    expect(auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      summary.id,
      FIRST_WAIT,
    );
    expect(auth.listSandboxes.mock.invocationCallOrder[0]).toBeLessThan(
      auth.cancelSandboxWake.mock.invocationCallOrder[0],
    );
    expect(mocks.success).toHaveBeenCalledTimes(1);
    expect(mocks.warning).not.toHaveBeenCalled();
  });

  it("leaves a genuine replacement alone when refreshing a preloaded older wait", async () => {
    const { binding, client, cancel, queryKey } = openCreatedWait({
      sandboxes: [waitingSandbox(OLDER_WAIT)],
    });
    const { auth } = binding;
    auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [waitingSandbox(NEXT_WAIT)] },
    });

    fireEvent.click(cancel);
    await waitFor(() =>
      expect(mocks.warning).toHaveBeenCalledWith(
        "A different wait is active. Nothing was cancelled.",
      ),
    );

    expect(auth.listSandboxes).toHaveBeenCalledTimes(1);
    expect(auth.cancelSandboxWake).not.toHaveBeenCalled();
    expect(
      client.getQueryData<SandboxListResponse>(queryKey)?.sandboxes[0]
        .wakeOperationId,
    ).toBe(NEXT_WAIT);
  });

  describe("a Cancel whose verification read answers before any POST", () => {
    it.each([
      {
        name: "A already cancelled",
        read: () => cancelledAtRest(),
        message: /capacity wait cancelled/i,
        successes: 1,
      },
      {
        name: "A claimed capacity and is launching",
        read: () =>
          sandboxSummaryFixture({
            state: "starting",
            wakeOperationId: FIRST_WAIT,
            capacityWaitSupported: true,
          }),
        message: /The sandbox is starting\. It was too late to cancel\./,
        successes: 0,
      },
      {
        name: "a partial active A with neither capacityWaitSupported nor capacityWait",
        read: () =>
          sandboxSummaryFixture({
            state: "starting",
            wakeOperationId: FIRST_WAIT,
          }),
        message: /Couldn.t confirm/,
        successes: 0,
      },
      {
        name: "A claimed capacity and is awake",
        read: () =>
          sandboxSummaryFixture({
            state: "awake",
            wakeOperationId: FIRST_WAIT,
            capacityWaitSupported: true,
          }),
        message: /already awake/i,
        successes: 0,
      },
      {
        name: "a replacement Awake B",
        read: () =>
          sandboxSummaryFixture({
            state: "awake",
            wakeOperationId: NEXT_WAIT,
            capacityWaitSupported: true,
          }),
        message: /another wake replaced this wait/i,
        successes: 0,
      },
      {
        name: "an unknown rest with no cancellation",
        read: () => sandboxSummaryFixture({ state: "suspended" }),
        message: /Couldn.t confirm/,
        successes: 0,
      },
    ])(
      "shows its own single message when the list over an absent row shows $name, with no POST or verb",
      async ({ read, message, successes }) => {
        const { binding, client, cancel } = openCreatedWait({ sandboxes: [] });
        binding.auth.listSandboxes.mockResolvedValueOnce({
          kind: "ok",
          response: { sandboxes: [read()] },
        });

        fireEvent.click(cancel);
        await waitFor(() => expect(client.isMutating()).toBe(0));

        const shown = [
          ...mocks.success.mock.calls,
          ...mocks.info.mock.calls,
          ...mocks.warning.mock.calls,
          ...mocks.error.mock.calls,
        ].map((call) => String(call[0]));
        expect(shown).toHaveLength(1);
        expect(shown[0]).toMatch(message);
        expect(mocks.success).toHaveBeenCalledTimes(successes);
        expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
        expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      },
    );

    it("sends exactly one POST when the verification read still shows A queued", async () => {
      const { binding, client, cancel, summary } = openCreatedWait({
        sandboxes: [],
      });
      binding.auth.listSandboxes
        .mockResolvedValueOnce({
          kind: "ok",
          response: { sandboxes: [summary] },
        })
        .mockResolvedValueOnce({
          kind: "ok",
          response: { sandboxes: [cancelledAtRest()] },
        });

      fireEvent.click(cancel);
      await waitFor(() => expect(client.isMutating()).toBe(0));

      expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
        summary.id,
        FIRST_WAIT,
      );
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    });
  });

  it("shows an inline failure if the just-created wait cannot be verified", async () => {
    const { binding, cancel } = openCreatedWait({ sandboxes: [] });
    binding.auth.listSandboxes.mockResolvedValueOnce({
      kind: "network-error",
      detail: "offline",
    });
    fireEvent.click(cancel);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't cancel the wait. Try again.",
    );
    expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
  });

  it("stops without writing or reporting to a new account during the refresh", async () => {
    const { binding, summary, client, cancel } = openCreatedWait({
      sandboxes: [],
    });
    const read = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(read.promise);
    fireEvent.click(cancel);
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-b", username: "grace" },
      });
      read.resolve({ kind: "ok", response: { sandboxes: [summary] } });
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
    expect(mocks.warning).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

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
