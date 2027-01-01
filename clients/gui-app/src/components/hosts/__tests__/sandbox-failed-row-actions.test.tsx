import { v5 as uuidv5 } from "uuid";
import { QueryClient } from "@tanstack/react-query";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxFailedRowActions } from "@/components/hosts/sandbox-failed-row-actions";
import {
  HOST_SANDBOX_STATES,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { leaveFailedSandboxOperation } from "@/hooks/sandboxes/__tests__/sandbox-operation-fixture";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import {
  chooseAcme,
  ACME_ACCOUNT,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxFailedRowRetryStore } from "@/stores/sandboxes/sandbox-failed-row-retry-store";
import {
  clearSandboxFailedRowRetryStorage,
  SANDBOX_FAILED_ROW_RETRY_STORAGE_PREFIX,
  sandboxFailedRowRetryStorageKey,
} from "@/stores/sandboxes/__tests__/sandbox-failed-row-retry-storage";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { SandboxBillingRuntime } from "@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  toastError:
    vi.fn<
      (message: string, data: { readonly id: string } | undefined) => void
    >(),
  toastInfo: vi.fn<(message: string) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    info: mocks.toastInfo,
    success: mocks.toastSuccess,
  },
}));
const TEAM_CONFIGURATION: SandboxPageConfiguration = {
  kind: "team",
  teamId: "team-acme",
  teamName: "Acme",
  environmentId: "env-acme",
};

const PERSONAL_CONFIGURATION: SandboxPageConfiguration = { kind: "personal" };
const environmentListRequests: number[] = [];
const FAILED_SANDBOX_ID = "failed-team-sandbox";
const SUCCESSFUL_REPLAY_ADVANCES_ATTEMPT = {
  creating: false,
  awake: false,
  suspending: false,
  suspended: false,
  resuming: false,
  stopping: false,
  stopped: false,
  starting: false,
  destroying: true,
  destroyed: true,
  failed: true,
  released: false,
} satisfies Record<HostSandboxState, boolean>;
const SUCCESSFUL_REPLAY_ROW_STATE_CASES = HOST_SANDBOX_STATES.map(
  (state) => [state, SUCCESSFUL_REPLAY_ADVANCES_ATTEMPT[state]] as const,
);

type RetryWindowModules = {
  readonly SandboxFailedRowActions: typeof import("@/components/hosts/sandbox-failed-row-actions").SandboxFailedRowActions;
  readonly SandboxBillingRuntime: typeof import("@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture").SandboxBillingRuntime;
  readonly useAuthStore: typeof import("@/stores/auth/auth-store").useAuthStore;
  readonly createFakeSandboxBinding: typeof import("@/hooks/sandboxes/__tests__/sandbox-binding-fixture").createFakeSandboxBinding;
};

async function importRetryWindow(): Promise<RetryWindowModules> {
  vi.resetModules();
  const [actions, billing, auth, binding] = await Promise.all([
    import("@/components/hosts/sandbox-failed-row-actions"),
    import("@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture"),
    import("@/stores/auth/auth-store"),
    import("@/hooks/sandboxes/__tests__/sandbox-binding-fixture"),
  ]);
  return {
    SandboxFailedRowActions: actions.SandboxFailedRowActions,
    SandboxBillingRuntime: billing.SandboxBillingRuntime,
    useAuthStore: auth.useAuthStore,
    createFakeSandboxBinding: binding.createFakeSandboxBinding,
  };
}

function signInRetryWindow(modules: RetryWindowModules, userId: string): void {
  modules.useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: "Viewer", email: "viewer@example.test" },
    contextMetadata: { userId, username: "viewer" },
  });
}

function renderRetryWindow(
  modules: RetryWindowModules,
  binding: FakeSandboxBinding,
  windowName: string,
) {
  return render(
    <modules.SandboxBillingRuntime
      answer={{ kind: "ready", role: "editor" }}
      hostId={`billing-${windowName}`}
      environmentId="env-acme"
      queryClient={undefined}
      onBinding={(runtimeBinding: HostRuntimeBinding<HostRpcRegistry>) => {
        vi.spyOn(runtimeBinding.auth, "getTeamEnvironment").mockImplementation(
          (teamId) => binding.auth.getTeamEnvironment(teamId),
        );
        vi.spyOn(runtimeBinding.auth, "createSandbox").mockImplementation(
          (request) => binding.auth.createSandbox(request),
        );
      }}
      onEnvironmentListRead={null}
    >
      <modules.SandboxFailedRowActions
        summary={failedRowSummary()}
        configuration={PERSONAL_CONFIGURATION}
        credits={PERSONAL_CONFIGURATION}
      />
    </modules.SandboxBillingRuntime>,
  );
}

function refusalWith(
  status: number,
  code: string,
): Extract<SandboxCreateFetchResult, { readonly kind: "refused" }> {
  return {
    kind: "refused",
    status,
    code,
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function refusedCreate(): Extract<
  SandboxCreateFetchResult,
  { readonly kind: "refused" }
> {
  return {
    kind: "refused",
    status: 402,
    code: "insufficient_credit",
    reason: "denied",
    shortfallMc: 1_200,
    newRateMcPerHour: 1_200,
    currentAwakeBurnMcPerHour: 0,
    message: null,
    creditSource: "team",
  };
}

interface RetryRefusalCase {
  readonly reader: string;
  readonly configuration: SandboxPageConfiguration;
  readonly environmentRole: "admin" | "editor" | "viewer";
  readonly refusal: SandboxCreateFetchResult;
  readonly expected: string;
}

async function retryAndExpectToast(options: {
  readonly configuration: SandboxPageConfiguration;
  readonly environmentRole: "admin" | "editor" | "viewer";
  readonly refusal: SandboxCreateFetchResult;
  readonly expected: string | null;
  readonly retryAgain: boolean;
}): Promise<ReadonlyArray<string | null>> {
  const { configuration, environmentRole, refusal, expected, retryAgain } =
    options;
  const binding = createFakeSandboxBinding();
  const queryClient = createQueryClient();
  signInAs("viewer");
  const view = renderFailedRow(
    binding,
    configuration,
    environmentRole,
    queryClient,
  );
  binding.auth.createSandbox.mockResolvedValue(refusal);
  if (configuration.kind === "team") {
    await waitFor(() => {
      expect(environmentListRequests.length).toBeGreaterThan(0);
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some(
            (query) =>
              query.queryKey.includes("environment.list") &&
              query.state.status === "success",
          ),
      ).toBe(true);
    });
  }
  await userEvent.click(await screen.findByRole("button", { name: "Retry" }));

  await waitFor(() =>
    expected === null
      ? expect(mocks.toastError).toHaveBeenCalledTimes(1)
      : expect(mocks.toastError).toHaveBeenCalledWith(expected),
  );
  expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1);
  if (retryAgain) {
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2),
    );
  }
  view.unmount();
  return binding.auth.createSandbox.mock.calls.map(
    ([request]) => request.clientRequestId,
  );
}

function signInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: "Viewer", email: "viewer@example.test" },
    contextMetadata: { userId, username: "viewer" },
  });
}

function renderFailedRow(
  binding: FakeSandboxBinding,
  configuration: SandboxPageConfiguration,
  environmentRole: "admin" | "editor" | "viewer",
  queryClient: QueryClient,
) {
  return renderFailedRows({
    binding,
    configuration,
    environmentRole,
    queryClient,
    rows: [{ key: "failed-row", summary: failedRowSummary() }],
  });
}

function renderFailedRows({
  binding,
  configuration,
  environmentRole,
  queryClient,
  rows,
}: {
  binding: FakeSandboxBinding;
  configuration: SandboxPageConfiguration;
  environmentRole: "admin" | "editor" | "viewer";
  queryClient: QueryClient;
  rows: readonly { key: string; summary: SandboxSummary }[];
}) {
  mocks.binding = binding;
  if (configuration.kind === "team") {
    binding.auth.getTeamEnvironment.mockResolvedValue({
      kind: "ok",
      environmentId: configuration.environmentId ?? "env-acme",
    });
  }
  return render(
    <SandboxBillingRuntime
      answer={{ kind: "ready", role: environmentRole }}
      hostId="billing-host"
      environmentId={
        configuration.kind === "team"
          ? (configuration.environmentId ?? "env-acme")
          : "env-acme"
      }
      queryClient={queryClient}
      onBinding={(runtimeBinding: HostRuntimeBinding<HostRpcRegistry>) => {
        const fakeBinding = mocks.binding;
        if (fakeBinding === null) {
          throw new Error("the fake AuthService answers were not prepared");
        }
        vi.spyOn(runtimeBinding.auth, "getTeamEnvironment").mockImplementation(
          (teamId) => fakeBinding.auth.getTeamEnvironment(teamId),
        );
        vi.spyOn(runtimeBinding.auth, "createSandbox").mockImplementation(
          (request) => fakeBinding.auth.createSandbox(request),
        );
        vi.spyOn(runtimeBinding.auth, "listSandboxes").mockImplementation(() =>
          fakeBinding.auth.listSandboxes(),
        );
        const { directory } = runtimeBinding;
        const refresh = directory.refresh.bind(directory);
        vi.spyOn(directory, "refresh").mockImplementation(() => {
          fakeBinding.directory.refresh();
          return refresh();
        });
      }}
      onEnvironmentListRead={() => {
        environmentListRequests.push(1);
      }}
    >
      {rows.map(({ key, summary }) => (
        <SandboxFailedRowActions
          key={key}
          summary={summary}
          configuration={configuration}
          credits={configuration}
        />
      ))}
    </SandboxBillingRuntime>,
  );
}

function failedRowSummary(): SandboxSummary {
  return sandboxSummaryFixture({
    id: FAILED_SANDBOX_ID,
    state: "failed",
    environmentId: "env-acme",
  });
}

beforeEach(() => {
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  clearSandboxFailedRowRetryStorage();
  useSandboxFailedRowRetryStore.setState({
    byAccountAndRow: {},
    knownAttempts: {},
  });
});

afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
  vi.useRealTimers();
  mocks.binding = null;
  environmentListRequests.length = 0;
  mocks.toastError.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastInfo.mockReset();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useSandboxFailedRowRetryStore.setState({
    byAccountAndRow: {},
    knownAttempts: {},
  });
  clearSandboxFailedRowRetryStorage();
});

function createdSandbox(
  state: "creating" | "failed" | "awake" | "destroying" | "destroyed",
): SandboxSummary {
  return sandboxSummaryFixture({
    id: "created-sandbox",
    hostId: "created-host",
    state,
    failureCode: state === "failed" ? "boot-timeout" : null,
    lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
  });
}

const FAILED_LINE =
  "Couldn't start build-box at 11:01 · The sandbox took too long to start. · SBX-0414";
const FAILED_TOAST = [
  FAILED_LINE,
  { id: "sandbox-create-failed:created-sandbox" },
] as const;

/** What sonner would hold: calls that share an id are one toast. */
function errorToastsShown(): ReadonlyArray<string> {
  const shown = new Map<string | number, string>();
  mocks.toastError.mock.calls.forEach(([message, data], call) => {
    shown.set(data === undefined ? call : data.id, message);
  });
  return [...shown.values()];
}

const RETRY_REFUSAL_CASES: readonly RetryRefusalCase[] = [
  {
    reader: "Editor",
    configuration: TEAM_CONFIGURATION,
    environmentRole: "editor",
    refusal: refusedCreate(),
    expected: "The team's credits don't cover an hour of this sandbox.",
  },
  {
    reader: "Admin",
    configuration: TEAM_CONFIGURATION,
    environmentRole: "admin",
    refusal: refusedCreate(),
    expected:
      "The team's credits don't cover an hour of this sandbox. Add $1.20 and try again.",
  },
  {
    reader: "Personal reader",
    configuration: PERSONAL_CONFIGURATION,
    environmentRole: "editor",
    refusal: { ...refusedCreate(), creditSource: "personal" },
    expected:
      "Your credits don't cover an hour of this sandbox. Add $1.20 and try again.",
  },
  {
    reader: "team reader with an unverified balance",
    configuration: TEAM_CONFIGURATION,
    environmentRole: "editor",
    refusal: { ...refusedCreate(), reason: "unverified" },
    expected:
      "Traycer couldn't confirm your credit balance. Try again in a moment.",
  },
];

describe("SandboxFailedRowActions Retry", () => {
  it.each([{}, { keepProgramsMinutes: 4320 }])(
    "preserves the Linux period %j when retrying a failed create",
    async (programs) => {
      const binding = createFakeSandboxBinding();
      signInAs("viewer");
      binding.auth.createSandbox.mockResolvedValue(refusedCreate());
      renderFailedRows({
        binding,
        configuration: PERSONAL_CONFIGURATION,
        environmentRole: "editor",
        queryClient: createQueryClient(),
        rows: [
          { key: "failed", summary: { ...failedRowSummary(), ...programs } },
        ],
      });
      await userEvent.click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1);
      const request = binding.auth.createSandbox.mock.calls[0][0];
      if ("keepProgramsMinutes" in programs)
        expect(request.keepProgramsMinutes).toBe(4320);
      else expect(request).not.toHaveProperty("keepProgramsMinutes");
    },
  );
  it("names a failed Stop on the failed sandbox and offers no Retry for it", async () => {
    const queryClient = createQueryClient();
    signInAs("viewer");
    renderFailedRow(
      createFakeSandboxBinding(),
      PERSONAL_CONFIGURATION,
      "editor",
      queryClient,
    );
    await screen.findByRole("button", { name: "Retry" });
    const userId = useAuthStore.getState().contextMetadata?.userId;
    if (userId === undefined) throw new Error("Expected a signed-in user");
    await leaveFailedSandboxOperation(
      queryClient,
      FAILED_SANDBOX_ID,
      "stop",
      userId,
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      `Couldn't stop ${failedRowSummary().displayName}`,
    );
    expect(
      within(alert)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Details"]);
  });

  it.each(RETRY_REFUSAL_CASES)(
    "shows the right create refusal to a $reader after Retry",
    async ({ configuration, environmentRole, refusal, expected }) => {
      await retryAndExpectToast({
        configuration,
        environmentRole,
        refusal,
        expected,
        retryAgain: false,
      });
    },
  );

  it.each([
    {
      state: "creating" as const,
      said: ["Starting sandbox · build-box"],
      told: [],
      refused: [],
    },
    { state: "failed" as const, said: [], told: [], refused: [FAILED_TOAST] },
    {
      state: "awake" as const,
      said: ["Created build-box"],
      told: [],
      refused: [],
    },
    {
      state: "destroyed" as const,
      said: [],
      told: ["build-box was already destroyed"],
      refused: [],
    },
    { state: "destroying" as const, said: [], told: [], refused: [] },
  ])(
    "says how a Retry answered with a $state sandbox stands",
    async ({ state, said, told, refused }) => {
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue({
        kind: "ok",
        accepted: {
          sandboxId: "created-sandbox",
          hostId: "created-host",
          sandbox: createdSandbox(state),
        },
      });
      signInAs("viewer");
      renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );

      await userEvent.click(
        await screen.findByRole("button", { name: "Retry" }),
      );

      // The claim is released once the answer has been dealt with.
      await waitFor(() => {
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1);
        expect(
          useSandboxFailedRowRetryStore.getState().byAccountAndRow[
            `viewer:${FAILED_SANDBOX_ID}`
          ]?.inFlight,
        ).not.toBe(true);
      });
      expect(mocks.toastSuccess.mock.calls).toEqual(said.map((line) => [line]));
      expect(mocks.toastInfo.mock.calls).toEqual(told.map((line) => [line]));
      expect(mocks.toastError.mock.calls).toEqual(refused);
    },
  );

  it.each([
    {
      state: "failed" as const,
      refused: [FAILED_TOAST],
      directoryReads: 0,
    },
    { state: "awake" as const, refused: [], directoryReads: 1 },
  ])(
    "follows a Retry answered creating until its row is $state",
    async ({ state, refused, directoryReads }) => {
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue({
        kind: "ok",
        accepted: {
          sandboxId: "created-sandbox",
          hostId: "created-host",
          sandbox: createdSandbox("creating"),
        },
      });
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [createdSandbox(state)] },
      });
      signInAs("viewer");
      renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      const retry = await screen.findByRole("button", { name: "Retry" });
      vi.useFakeTimers();

      fireEvent.click(retry);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(mocks.toastSuccess.mock.calls).toEqual([
        ["Starting sandbox · build-box"],
      ]);
      expect(mocks.toastError).not.toHaveBeenCalled();
      binding.directory.refresh.mockClear();

      await act(() => vi.advanceTimersByTimeAsync(2_000));

      expect(mocks.toastError.mock.calls).toEqual(refused);
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
      expect(binding.directory.refresh).toHaveBeenCalledTimes(directoryReads);
    },
  );

  it("stops following a Retry whose row no list holds after twice its wake budget", async () => {
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox.mockResolvedValue({
      kind: "ok",
      accepted: {
        sandboxId: "created-sandbox",
        hostId: "created-host",
        sandbox: { ...createdSandbox("creating"), wakeBudgetMs: 130_000 },
      },
    });
    signInAs("viewer");
    renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    vi.useFakeTimers();

    fireEvent.click(retry);
    await act(() => vi.advanceTimersByTimeAsync(100));
    await act(() => vi.advanceTimersByTimeAsync(320_000));

    // Every 2 s for 260 s; the stop runs ahead of the read due at the bound.
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(129);
    expect(mocks.toastSuccess.mock.calls).toEqual([
      ["Starting sandbox · build-box"],
    ]);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it.each([
    { second: "creating" as const, saidBeforeTheRead: 0 },
    { second: "failed" as const, saidBeforeTheRead: 1 },
  ])(
    "shows one failure toast when a second Retry is answered $second for a sandbox that fails",
    async ({ second, saidBeforeTheRead }) => {
      const binding = createFakeSandboxBinding();
      for (const state of ["creating", second] as const) {
        binding.auth.createSandbox.mockResolvedValueOnce({
          kind: "ok",
          accepted: {
            sandboxId: "created-sandbox",
            hostId: "created-host",
            sandbox: createdSandbox(state),
          },
        });
      }
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [createdSandbox("failed")] },
      });
      signInAs("viewer");
      renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      const retry = await screen.findByRole("button", { name: "Retry" });
      vi.useFakeTimers();

      // Both answers are in before the first press's row is read.
      fireEvent.click(retry);
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2);
      expect(mocks.toastError).toHaveBeenCalledTimes(saidBeforeTheRead);

      await act(() => vi.advanceTimersByTimeAsync(5_000));

      // Said twice, shown once.
      expect(errorToastsShown()).toEqual([FAILED_LINE]);
      expect(mocks.toastError.mock.calls).toEqual([FAILED_TOAST, FAILED_TOAST]);
    },
  );

  it.each([
    ["401", { kind: "unauthorized", status: 401 }, true],
    ["403", { kind: "unauthorized", status: 403 }, true],
    ["402", refusedCreate(), false],
    ["404 sandbox_not_found", refusalWith(404, "sandbox_not_found"), true],
    [
      "502 provider_failed with a reserved row",
      {
        ...refusalWith(502, "provider_failed"),
        createdSandbox: {
          sandboxId: "created-after-provider-failure",
          hostId: "failed-create-host",
        },
      },
      false,
    ],
    [
      "502 provider_failed without a row",
      refusalWith(502, "provider_failed"),
      true,
    ],
    ["429 rate limited", refusalWith(429, "rate_limited"), true],
    [
      "409 sandbox_transition_conflict with an unknown reserved row",
      {
        ...refusalWith(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
        createdSandbox: {
          sandboxId: "unknown-state-sandbox",
          hostId: "failed-create-host",
        },
      },
      true,
    ],
    [
      "503 provider_unavailable",
      refusalWith(503, "provider_unavailable"),
      true,
    ],
    ["400 shape_not_offered", refusalWith(400, "shape_not_offered"), true],
    ["network error", { kind: "network-error", detail: "offline" }, true],
  ] as const)(
    "uses the correct request key after a %s",
    async (_status, answer, keepsKey) => {
      const keys = await retryAndExpectToast({
        configuration: PERSONAL_CONFIGURATION,
        environmentRole: "editor",
        refusal: answer,
        expected: null,
        retryAgain: true,
      });

      expect(keys[1] === keys[0]).toBe(keepsKey);
    },
  );

  it("reuses a 409 key until a terminal replay row advances it", async () => {
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox
      .mockResolvedValueOnce({
        ...refusalWith(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
        createdSandbox: {
          sandboxId: "transitioned-sandbox",
          hostId: "failed-create-host",
        },
      })
      .mockResolvedValueOnce({
        kind: "ok",
        accepted: {
          sandboxId: "transitioned-sandbox",
          hostId: "failed-create-host",
          sandbox: sandboxSummaryFixture({
            id: "transitioned-sandbox",
            hostId: "failed-create-host",
            state: "destroyed",
          }),
        },
      })
      .mockResolvedValue({ kind: "network-error", detail: "timeout" });
    const view = renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    try {
      signInAs("account-a");
      const keys: Array<string | null> = [];
      for (
        let expectedCallCount = 1;
        expectedCallCount <= 3;
        expectedCallCount += 1
      ) {
        await userEvent.click(
          await screen.findByRole("button", { name: "Retry" }),
        );
        await waitFor(() =>
          expect(binding.auth.createSandbox).toHaveBeenCalledTimes(
            expectedCallCount,
          ),
        );
        keys.push(
          binding.auth.createSandbox.mock.calls[expectedCallCount - 1]?.[0]
            .clientRequestId ?? null,
        );
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
            "disabled",
            false,
          ),
        );
      }
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[1]);
    } finally {
      view.unmount();
    }
  });

  it("shares attempts across windows and ignores a late older completion", async () => {
    const firstAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
    const oldWindowAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
    const secondAttemptAnswer =
      Promise.withResolvers<SandboxCreateFetchResult>();
    const thirdAttemptAnswer =
      Promise.withResolvers<SandboxCreateFetchResult>();
    const currentAttemptAnswer =
      Promise.withResolvers<SandboxCreateFetchResult>();

    const firstWindow = await importRetryWindow();
    const firstBinding = firstWindow.createFakeSandboxBinding();
    firstBinding.auth.createSandbox.mockImplementationOnce(
      () => firstAnswer.promise,
    );
    const firstView = renderRetryWindow(firstWindow, firstBinding, "first");
    signInRetryWindow(firstWindow, "account-a");
    await userEvent.click(
      await within(firstView.container).findByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() =>
      expect(firstBinding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    const firstKey =
      firstBinding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;

    const oldWindow = await importRetryWindow();
    const oldWindowBinding = oldWindow.createFakeSandboxBinding();
    oldWindowBinding.auth.createSandbox.mockImplementationOnce(
      () => oldWindowAnswer.promise,
    );
    const oldWindowView = renderRetryWindow(
      oldWindow,
      oldWindowBinding,
      "second",
    );
    signInRetryWindow(oldWindow, "account-a");
    await userEvent.click(
      await within(oldWindowView.container).findByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() =>
      expect(oldWindowBinding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    expect(
      oldWindowBinding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId,
    ).toBe(firstKey);

    await act(async () => {
      firstAnswer.resolve({ kind: "network-error", detail: "timeout" });
      await firstAnswer.promise;
    });
    await waitFor(() =>
      expect(
        within(firstView.container).getByRole("button", { name: "Retry" }),
      ).toHaveProperty("disabled", false),
    );

    const freshWindow = await importRetryWindow();
    const freshBinding = freshWindow.createFakeSandboxBinding();
    freshBinding.auth.createSandbox.mockImplementationOnce(
      () => secondAttemptAnswer.promise,
    );
    const freshView = renderRetryWindow(freshWindow, freshBinding, "fresh");
    signInRetryWindow(freshWindow, "account-a");
    await userEvent.click(
      await within(freshView.container).findByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() =>
      expect(freshBinding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    const secondKey =
      freshBinding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
    expect(secondKey).toBe(firstKey);

    await act(async () => {
      secondAttemptAnswer.resolve(refusedCreate());
      await secondAttemptAnswer.promise;
    });
    await waitFor(() =>
      expect(
        within(freshView.container).getByRole("button", { name: "Retry" }),
      ).toHaveProperty("disabled", false),
    );

    freshBinding.auth.createSandbox.mockImplementationOnce(
      () => thirdAttemptAnswer.promise,
    );
    await userEvent.click(
      await within(freshView.container).findByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() =>
      expect(freshBinding.auth.createSandbox).toHaveBeenCalledTimes(2),
    );
    const thirdKey =
      freshBinding.auth.createSandbox.mock.calls[1]?.[0].clientRequestId;
    expect(thirdKey).not.toBe(secondKey);
    await act(async () => {
      thirdAttemptAnswer.resolve(refusedCreate());
      await thirdAttemptAnswer.promise;
    });
    await waitFor(() =>
      expect(
        within(freshView.container).getByRole("button", { name: "Retry" }),
      ).toHaveProperty("disabled", false),
    );

    const currentWindow = await importRetryWindow();
    const currentBinding = currentWindow.createFakeSandboxBinding();
    currentBinding.auth.createSandbox.mockImplementationOnce(
      () => currentAttemptAnswer.promise,
    );
    const currentView = renderRetryWindow(
      currentWindow,
      currentBinding,
      "current",
    );
    signInRetryWindow(currentWindow, "account-a");
    await userEvent.click(
      await within(currentView.container).findByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() =>
      expect(currentBinding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    const currentAttemptKey =
      currentBinding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
    expect(currentAttemptKey).not.toBe(thirdKey);
    await act(async () => {
      currentAttemptAnswer.resolve({
        kind: "network-error",
        detail: "timeout",
      });
      await currentAttemptAnswer.promise;
    });
    await waitFor(() =>
      expect(
        within(currentView.container).getByRole("button", { name: "Retry" }),
      ).toHaveProperty("disabled", false),
    );

    await act(async () => {
      oldWindowAnswer.resolve(refusedCreate());
      await oldWindowAnswer.promise;
    });
    await waitFor(() =>
      expect(
        within(oldWindowView.container).getByRole("button", {
          name: "Retry",
        }),
      ).toHaveProperty("disabled", false),
    );

    const newestWindow = await importRetryWindow();
    const newestBinding = newestWindow.createFakeSandboxBinding();
    newestBinding.auth.createSandbox.mockResolvedValue({
      kind: "network-error",
      detail: "timeout",
    });
    const newestView = renderRetryWindow(newestWindow, newestBinding, "newest");
    signInRetryWindow(newestWindow, "account-a");
    await userEvent.click(
      await within(newestView.container).findByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() =>
      expect(newestBinding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(
        within(newestView.container).getByRole("button", {
          name: "Retry",
        }),
      ).toHaveProperty("disabled", false),
    );
    expect(
      newestBinding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId,
    ).toBe(currentAttemptKey);

    firstView.unmount();
    oldWindowView.unmount();
    freshView.unmount();
    currentView.unmount();
    newestView.unmount();
  });

  it("caps persisted attempts at 200 by dropping the oldest written entry", async () => {
    const oldestKey = sandboxFailedRowRetryStorageKey("older-account:row-0");
    const nextOldestKey = sandboxFailedRowRetryStorageKey(
      "older-account:row-1",
    );
    for (let index = 0; index < 200; index += 1) {
      window.localStorage.setItem(
        sandboxFailedRowRetryStorageKey(`older-account:row-${index}`),
        JSON.stringify({ attempt: index + 1, writtenAt: index + 1 }),
      );
    }
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox.mockResolvedValue(refusedCreate());
    const view = renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    signInAs("account-a");
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
        "disabled",
        false,
      ),
    );

    const keys = Array.from(
      { length: window.localStorage.length },
      (_, index) => window.localStorage.key(index),
    ).filter(
      (key): key is string =>
        key?.startsWith(SANDBOX_FAILED_ROW_RETRY_STORAGE_PREFIX) === true,
    );
    expect(keys).toHaveLength(200);
    expect(window.localStorage.getItem(oldestKey)).toBeNull();
    expect(window.localStorage.getItem(nextOldestKey)).not.toBeNull();
    view.unmount();
  });

  it.each([
    ["malformed JSON", "{"],
    ["schema-invalid JSON", JSON.stringify({ attempt: -1, writtenAt: 1 })],
  ] as const)(
    "replaces a %s attempt record after a terminal Retry",
    async (_case, invalidRecord) => {
      const storageKey = sandboxFailedRowRetryStorageKey(
        `account-a:${FAILED_SANDBOX_ID}`,
      );
      window.localStorage.setItem(storageKey, invalidRecord);
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue(refusedCreate());
      const view = renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      let unmountFreshView: (() => void) | null = null;
      try {
        const retry = await screen.findByRole("button", { name: "Retry" });
        act(() => signInAs("account-a"));
        expect(useAuthStore.getState().contextMetadata?.userId).toBe(
          "account-a",
        );
        await userEvent.click(retry);
        await waitFor(() =>
          expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
        );
        const firstKey =
          binding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
            "disabled",
            false,
          ),
        );
        const persisted = JSON.parse(
          window.localStorage.getItem(storageKey) ?? "null",
        ) as { attempt: number };
        expect(persisted.attempt).toBe(1);
        binding.auth.createSandbox.mockResolvedValue({
          kind: "network-error",
          detail: "timeout",
        });
        await userEvent.click(screen.getByRole("button", { name: "Retry" }));
        await waitFor(() =>
          expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2),
        );
        const recoveredKey =
          binding.auth.createSandbox.mock.calls[1]?.[0].clientRequestId;
        expect(recoveredKey).not.toBe(firstKey);
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
            "disabled",
            false,
          ),
        );

        const freshWindow = await importRetryWindow();
        const freshBinding = freshWindow.createFakeSandboxBinding();
        freshBinding.auth.createSandbox.mockResolvedValue({
          kind: "network-error",
          detail: "timeout",
        });
        const freshView = renderRetryWindow(
          freshWindow,
          freshBinding,
          "invalid-record-recovery",
        );
        unmountFreshView = () => freshView.unmount();
        const freshRetry = await within(freshView.container).findByRole(
          "button",
          { name: "Retry" },
        );
        act(() => signInRetryWindow(freshWindow, "account-a"));
        expect(
          freshWindow.useAuthStore.getState().contextMetadata?.userId,
        ).toBe("account-a");
        await userEvent.click(freshRetry);
        await waitFor(() =>
          expect(freshBinding.auth.createSandbox).toHaveBeenCalledTimes(1),
        );
        const freshKey =
          freshBinding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
        expect(freshKey).toBe(recoveredKey);
        await waitFor(() =>
          expect(
            within(freshView.container).getByRole("button", { name: "Retry" }),
          ).toHaveProperty("disabled", false),
        );
      } finally {
        view.unmount();
        unmountFreshView?.();
      }
    },
  );

  it("publishes a recovered write-fallback attempt for a fresh window", async () => {
    const storageKey = sandboxFailedRowRetryStorageKey(
      `account-a:${FAILED_SANDBOX_ID}`,
    );
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    let failWrite = true;
    setItem.mockImplementation((key, value) => {
      if (failWrite && key === storageKey)
        throw new Error("localStorage write failed");
      originalSetItem(key, value);
    });

    const firstAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox.mockImplementationOnce(
      () => firstAnswer.promise,
    );
    binding.auth.createSandbox.mockResolvedValue({
      kind: "network-error",
      detail: "timeout",
    });
    const view = renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    let unmountFreshView: (() => void) | null = null;
    try {
      signInAs("account-a");
      await userEvent.click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
      );
      const firstKey =
        binding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
      await act(async () => {
        firstAnswer.resolve(refusedCreate());
        await firstAnswer.promise;
      });
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
          "disabled",
          false,
        ),
      );

      failWrite = false;
      await userEvent.click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2),
      );
      const recoveredKey =
        binding.auth.createSandbox.mock.calls[1]?.[0].clientRequestId;
      expect(recoveredKey).not.toBe(firstKey);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
          "disabled",
          false,
        ),
      );

      const freshWindow = await importRetryWindow();
      const freshBinding = freshWindow.createFakeSandboxBinding();
      freshBinding.auth.createSandbox.mockResolvedValue({
        kind: "network-error",
        detail: "timeout",
      });
      const freshView = renderRetryWindow(
        freshWindow,
        freshBinding,
        "recovered",
      );
      unmountFreshView = () => freshView.unmount();
      signInRetryWindow(freshWindow, "account-a");
      await userEvent.click(
        await within(freshView.container).findByRole("button", {
          name: "Retry",
        }),
      );
      await waitFor(() =>
        expect(freshBinding.auth.createSandbox).toHaveBeenCalledTimes(1),
      );
      expect(
        freshBinding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId,
      ).toBe(recoveredKey);
      await waitFor(() =>
        expect(
          within(freshView.container).getByRole("button", { name: "Retry" }),
        ).toHaveProperty("disabled", false),
      );
    } finally {
      setItem.mockRestore();
      view.unmount();
      unmountFreshView?.();
    }
  });

  it("keeps its last persisted attempt through a later read outage", async () => {
    const storageKey = sandboxFailedRowRetryStorageKey(
      `account-a:${FAILED_SANDBOX_ID}`,
    );
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox
      .mockResolvedValueOnce(refusedCreate())
      .mockResolvedValue({ kind: "network-error", detail: "timeout" });
    const view = renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    let restoreReadSpy: (() => void) | null = null;
    try {
      signInAs("account-a");
      await userEvent.click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
      );
      const firstKey =
        binding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
          "disabled",
          false,
        ),
      );

      chooseAcme();
      const originalGetItem = window.localStorage.getItem.bind(
        window.localStorage,
      );
      const getItem = vi.spyOn(Storage.prototype, "getItem");
      restoreReadSpy = () => getItem.mockRestore();
      getItem.mockImplementation((key) => {
        if (key === storageKey) throw new Error("localStorage read failed");
        return originalGetItem(key);
      });

      for (
        let expectedCallCount = 2;
        expectedCallCount <= 3;
        expectedCallCount += 1
      ) {
        await userEvent.click(
          await screen.findByRole("button", { name: "Retry" }),
        );
        await waitFor(() =>
          expect(binding.auth.createSandbox).toHaveBeenCalledTimes(
            expectedCallCount,
          ),
        );
        const request =
          binding.auth.createSandbox.mock.calls[expectedCallCount - 1][0];
        expect(request.accountContext).toEqual(ACME_ACCOUNT);
        if (expectedCallCount === 2)
          useAccountContextStore.setState({
            accountContext: { type: "PERSONAL" },
          });
        const key = request.clientRequestId;
        if (expectedCallCount === 2) expect(key).not.toBe(firstKey);
        else
          expect(key).toBe(
            binding.auth.createSandbox.mock.calls[1]?.[0].clientRequestId,
          );
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
            "disabled",
            false,
          ),
        );
      }
    } finally {
      restoreReadSpy?.();
      view.unmount();
    }
  });

  it.each(["read", "write"] as const)(
    "advances across consecutive 402 replies while localStorage %s stays unavailable",
    async (failure) => {
      const storageKey = sandboxFailedRowRetryStorageKey(
        `account-a:${FAILED_SANDBOX_ID}`,
      );
      const originalGetItem = window.localStorage.getItem.bind(
        window.localStorage,
      );
      const originalSetItem = window.localStorage.setItem.bind(
        window.localStorage,
      );
      const getItem = vi.spyOn(Storage.prototype, "getItem");
      const setItem = vi.spyOn(Storage.prototype, "setItem");
      getItem.mockImplementation((key) => {
        if (failure === "read" && key === storageKey)
          throw new Error("localStorage read failed");
        return originalGetItem(key);
      });
      setItem.mockImplementation((key, value) => {
        if (failure === "write" && key === storageKey)
          throw new Error("localStorage write failed");
        originalSetItem(key, value);
      });

      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue(refusedCreate());
      const view = renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      const keys: Array<string | null> = [];
      try {
        await screen.findByRole("button", { name: "Retry" });
        act(() => {
          signInAs("account-a");
          chooseAcme();
        });
        for (
          let expectedCallCount = 1;
          expectedCallCount <= 3;
          expectedCallCount += 1
        ) {
          const team = expectedCallCount === 1;
          if (!team)
            act(() => {
              useAccountContextStore.setState({
                accountContext: { type: "PERSONAL" },
              });
            });
          expect(
            screen.getByText(
              team ? "Retry uses Acme's credits." : "Retry uses your credits.",
            ),
          ).toBeTruthy();
          await userEvent.click(
            await screen.findByRole("button", { name: "Retry" }),
          );
          await waitFor(() =>
            expect(binding.auth.createSandbox).toHaveBeenCalledTimes(
              expectedCallCount,
            ),
          );
          expect(
            binding.auth.createSandbox.mock.calls[expectedCallCount - 1][0]
              .accountContext,
          ).toEqual(team ? ACME_ACCOUNT : { type: "PERSONAL" });
          keys.push(
            binding.auth.createSandbox.mock.calls[expectedCallCount - 1]?.[0]
              .clientRequestId ?? null,
          );
          await waitFor(() =>
            expect(
              screen.getByRole("button", { name: "Retry" }),
            ).toHaveProperty("disabled", false),
          );
        }

        expect(keys[1]).not.toBe(keys[0]);
        expect(keys[2]).not.toBe(keys[1]);
        expect(keys[2]).not.toBe(keys[0]);
      } finally {
        getItem.mockRestore();
        setItem.mockRestore();
        view.unmount();
      }
    },
  );

  it.each([
    [
      "400 payer_not_available",
      {
        ...refusalWith(400, "payer_not_available"),
        message: "Acme cannot pay for this sandbox.",
      },
      false,
    ],
    ["402", refusedCreate(), false],
    ["network error", { kind: "network-error", detail: "offline" }, true],
  ] as const)(
    "serializes simultaneous Retry controls after a %s answer",
    async (_name, firstAnswer, keepsKey) => {
      const answer = Promise.withResolvers<SandboxCreateFetchResult>();
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockImplementationOnce(() => answer.promise);
      binding.auth.createSandbox.mockResolvedValue({
        kind: "network-error",
        detail: "offline",
      });
      const summary = failedRowSummary();
      renderFailedRows({
        binding,
        configuration: PERSONAL_CONFIGURATION,
        environmentRole: "editor",
        queryClient: createQueryClient(),
        rows: [
          { key: "first-control", summary },
          { key: "second-control", summary },
        ],
      });
      await waitFor(() =>
        expect(screen.getAllByTestId("sandbox-row-retry")).toHaveLength(2),
      );
      const [firstButton, secondButton] =
        screen.getAllByTestId("sandbox-row-retry");
      act(() => {
        signInAs("account-a");
        chooseAcme();
      });

      act(() => {
        fireEvent.click(firstButton);
        fireEvent.click(secondButton);
      });
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
      );
      const firstKey =
        binding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
      expect(firstButton).toHaveProperty("disabled", true);
      expect(secondButton).toHaveProperty("disabled", true);
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1);

      act(() => {
        useAccountContextStore.setState({
          accountContext: { type: "PERSONAL" },
        });
      });
      act(() => answer.resolve(firstAnswer));
      await waitFor(() => {
        expect(firstButton).toHaveProperty("disabled", false);
        expect(secondButton).toHaveProperty("disabled", false);
      });
      expect(
        screen.getAllByText(
          keepsKey ? "Retry uses Acme's credits." : "Retry uses your credits.",
        ),
      ).toHaveLength(2);
      await userEvent.click(secondButton);
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2),
      );

      const secondKey =
        binding.auth.createSandbox.mock.calls[1]?.[0].clientRequestId;
      expect(secondKey === firstKey).toBe(keepsKey);
      expect(
        binding.auth.createSandbox.mock.calls.map(
          ([request]) => request.accountContext,
        ),
      ).toEqual([ACME_ACCOUNT, keepsKey ? ACME_ACCOUNT : { type: "PERSONAL" }]);
    },
  );

  it.each([
    ["legacy", {}, 1, { type: "PERSONAL" }],
    ["malformed", { account: { type: "TEAM", teamId: "" } }, 2, ACME_ACCOUNT],
  ] as const)(
    "uses the right attempt and displayed payer for a %s saved Retry",
    async (_kind, record, attempt, account) => {
      const line =
        account.type === "TEAM"
          ? "Retry uses Acme's credits."
          : "Retry uses your credits.";
      const storageKey = sandboxFailedRowRetryStorageKey(
        `account-a:${FAILED_SANDBOX_ID}`,
      );
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({
          attempt: 1,
          writtenAt: 1,
          ...record,
        }),
      );
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue(refusedCreate());
      renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      const retry = await screen.findByRole("button", { name: "Retry" });
      act(() => {
        signInAs("account-a");
        chooseAcme();
      });
      expect.soft(screen.queryByText(line)).toBeTruthy();
      await userEvent.click(retry);
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
      );
      const suffix = account.type === "TEAM" ? ":team-1" : "";
      expect(binding.auth.createSandbox.mock.calls[0][0]).toMatchObject({
        accountContext: account,
        clientRequestId: uuidv5(
          `sandbox-failed-row-retry:${storageKey}:${attempt}${suffix}`,
          uuidv5.URL,
        ),
      });
    },
  );

  async function openPersonalRetry() {
    const binding = createFakeSandboxBinding();
    const create = binding.auth.createSandbox;
    create.mockResolvedValue({ kind: "network-error", detail: "timeout" });
    renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    act(() => {
      signInAs("account-a");
      chooseAcme();
      useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    });
    expect(screen.getByText("Retry uses your credits.")).toBeTruthy();
    const locks = installFakeWebLocks();
    onTestFinished(() => {
      locks.releaseAll();
      locks.restore();
    });
    const key = sandboxFailedRowRetryStorageKey(
      `account-a:${FAILED_SANDBOX_ID}`,
    );
    return { create, retry, key };
  }

  it("waits for another window's Retry and shows its payer before reusing its request", async () => {
    const { create, retry, key } = await openPersonalRetry();
    await act(async () => {
      await navigator.locks.request(key, async () => {
        await userEvent.click(retry);
        expect(create).not.toHaveBeenCalled();
        localStorage.setItem(
          key,
          JSON.stringify({ attempt: 0, writtenAt: 1, account: ACME_ACCOUNT }),
        );
      });
    });
    expect(screen.getByText("Retry uses Acme's credits.")).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    await userEvent.click(retry);
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        accountContext: ACME_ACCOUNT,
        clientRequestId: uuidv5(
          `sandbox-failed-row-retry:${key}:0:${ACME_ACCOUNT.teamId}`,
          uuidv5.URL,
        ),
      }),
    );
  });

  it("sends one create for two quick Retry presses waiting on the same row lock", async () => {
    const { create, retry, key } = await openPersonalRetry();
    await act(async () => {
      await navigator.locks.request(key, async () => {
        await userEvent.dblClick(retry);
        expect(create).not.toHaveBeenCalled();
      });
      // Take the lock after both presses so each has had its turn to claim the row.
      await navigator.locks.request(key, () => undefined);
    });
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ accountContext: { type: "PERSONAL" } }),
    );
  });

  it.each([true, false])(
    "shows another window's payer before sending its Retry, initially Acme: %s",
    async (team) => {
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue({
        kind: "network-error",
        detail: "timeout",
      });
      renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      const retry = await screen.findByRole("button", { name: "Retry" });
      act(() => {
        signInAs("account-a");
        chooseAcme();
        if (!team)
          useAccountContextStore.setState({
            accountContext: { type: "PERSONAL" },
          });
      });
      const personal = "Retry uses your credits.";
      const acme = "Retry uses Acme's credits.";
      expect(screen.getByText(team ? acme : personal)).toBeTruthy();
      const key = sandboxFailedRowRetryStorageKey(
        `account-a:${FAILED_SANDBOX_ID}`,
      );
      const account = team ? { type: "PERSONAL" } : ACME_ACCOUNT;
      localStorage.setItem(
        key,
        JSON.stringify({ attempt: 3, writtenAt: 1, account }),
      );
      fireEvent.click(retry);
      expect(binding.auth.createSandbox).not.toHaveBeenCalled();
      expect(screen.getByText(team ? personal : acme)).toBeTruthy();
      await userEvent.click(retry);
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1);
      expect(binding.auth.createSandbox.mock.calls[0][0]).toMatchObject({
        accountContext: account,
        clientRequestId: uuidv5(
          `sandbox-failed-row-retry:${key}:3${team ? "" : ":team-1"}`,
          uuidv5.URL,
        ),
      });
    },
  );

  it.each(["invalid JSON", "closed storage", "remembered", "another window"])(
    "recovers an uncertain Retry after %s",
    async (kind) => {
      const binding = createFakeSandboxBinding();
      binding.auth.createSandbox.mockResolvedValue({
        kind: "network-error",
        detail: "timeout",
      });
      const key = sandboxFailedRowRetryStorageKey(
        `account-a:${FAILED_SANDBOX_ID}`,
      );
      const mount = () =>
        renderFailedRow(
          binding,
          PERSONAL_CONFIGURATION,
          "editor",
          createQueryClient(),
        );
      const press = async () => {
        const button = await screen.findByRole("button", { name: "Retry" });
        const index = binding.auth.createSandbox.mock.calls.length;
        await userEvent.click(button);
        await waitFor(() => expect(button).toHaveProperty("disabled", false));
        return binding.auth.createSandbox.mock.calls[index][0].clientRequestId;
      };
      if (kind === "remembered")
        localStorage.setItem(
          key,
          JSON.stringify({ attempt: 3, writtenAt: 1, account: ACME_ACCOUNT }),
        );
      const view = mount();
      await screen.findByRole("button", { name: "Retry" });
      act(() => {
        signInAs("account-a");
        chooseAcme();
      });
      const first = await press();
      const reload = async () => {
        useSandboxFailedRowRetryStore.setState({
          knownAttempts: {},
          byAccountAndRow: {},
        });
        const fresh = mount();
        await screen.findByRole("button", { name: "Retry" });
        act(() => {
          signInAs("account-a");
          chooseAcme();
        });
        return fresh;
      };
      if (kind !== "remembered") view.unmount();
      localStorage.setItem(key, "{");
      const read = localStorage.getItem.bind(localStorage);
      const spy = vi.spyOn(Storage.prototype, "getItem");
      try {
        if (kind === "closed storage")
          spy.mockImplementation((k) => {
            if (k === key) throw new Error("closed");
            return read(k);
          });
        const current = kind === "remembered" ? view : await reload();
        const next = await press();
        if (kind === "remembered") {
          expect(next).toBe(first);
          return;
        }
        expect(next).not.toBe(first);
        expect(next).not.toBe(
          uuidv5(`sandbox-failed-row-retry:${key}:0`, uuidv5.URL),
        );
        if (kind === "another window") {
          localStorage.setItem(
            key,
            JSON.stringify({ attempt: 0, writtenAt: 1, account: ACME_ACCOUNT }),
          );
          expect(await press()).toBe(first);
        } else {
          if (kind === "invalid JSON") {
            current.unmount();
            await reload();
          }
          expect(await press()).toBe(next);
        }
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("reuses an uncertain Retry key after the failed row remounts", async () => {
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox.mockResolvedValue({
      kind: "network-error",
      detail: "timeout",
    });
    const firstView = renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    signInAs("account-a");
    chooseAcme();
    await userEvent.click(retry);
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    const firstKey =
      binding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    firstView.unmount();
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    useSandboxFailedRowRetryStore.setState({ knownAttempts: {} });

    renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    const remountedRetry = await screen.findByRole("button", { name: "Retry" });
    signInAs("account-a");
    await userEvent.click(remountedRetry);
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2),
    );

    expect(binding.auth.createSandbox.mock.calls[1][0]).toMatchObject({
      clientRequestId: firstKey,
      accountContext: ACME_ACCOUNT,
    });
  });

  it("keeps unresolved Retry keys separate by account for the same row", async () => {
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    const view = renderFailedRow(
      binding,
      PERSONAL_CONFIGURATION,
      "editor",
      createQueryClient(),
    );
    let retry = await screen.findByRole("button", { name: "Retry" });
    signInAs("account-a");
    await userEvent.click(retry);
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    const accountAKey =
      binding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
        "disabled",
        false,
      ),
    );

    retry = await screen.findByRole("button", { name: "Retry" });
    signInAs("account-b");
    await userEvent.click(retry);
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2),
    );
    const accountBKey =
      binding.auth.createSandbox.mock.calls[1]?.[0].clientRequestId;
    expect(accountBKey).not.toBe(accountAKey);

    retry = await screen.findByRole("button", { name: "Retry" });
    signInAs("account-a");
    await userEvent.click(retry);
    await waitFor(() =>
      expect(binding.auth.createSandbox).toHaveBeenCalledTimes(3),
    );
    expect(binding.auth.createSandbox.mock.calls[2]?.[0].clientRequestId).toBe(
      accountAKey,
    );
    view.unmount();
  });

  it.each(SUCCESSFUL_REPLAY_ROW_STATE_CASES)(
    "classifies a successful replay with a %s row state",
    async (state, advancesAttempt) => {
      const binding = createFakeSandboxBinding();
      const createAnswer: {
        resolve: ((result: SandboxCreateFetchResult) => void) | null;
      } = { resolve: null };
      binding.auth.createSandbox.mockImplementation(
        () =>
          new Promise((resolve) => {
            createAnswer.resolve = resolve;
          }),
      );
      const view = renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      const retry = await screen.findByRole("button", { name: "Retry" });
      signInAs("account-a");
      await userEvent.click(retry);
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(1),
      );
      const firstKey =
        binding.auth.createSandbox.mock.calls[0]?.[0].clientRequestId;
      await waitFor(() =>
        expect(
          useSandboxFailedRowRetryStore.getState().byAccountAndRow[
            `account-a:${FAILED_SANDBOX_ID}`
          ],
        ).toMatchObject({ key: firstKey, inFlight: true }),
      );
      view.unmount();

      const answer = createAnswer.resolve;
      if (answer === null)
        throw new Error("the create promise was not captured");
      act(() => {
        answer({
          kind: "ok",
          accepted: {
            sandboxId: "created-sandbox",
            hostId: "created-host",
            sandbox: sandboxSummaryFixture({
              id: "created-sandbox",
              hostId: "created-host",
              state,
            }),
          },
        });
      });
      await waitFor(() =>
        expect(
          useSandboxFailedRowRetryStore.getState().byAccountAndRow[
            `account-a:${FAILED_SANDBOX_ID}`
          ],
        ).toBeUndefined(),
      );

      binding.auth.createSandbox.mockResolvedValue({
        kind: "network-error",
        detail: "offline",
      });
      renderFailedRow(
        binding,
        PERSONAL_CONFIGURATION,
        "editor",
        createQueryClient(),
      );
      const remountedRetry = await screen.findByRole("button", {
        name: "Retry",
      });
      signInAs("account-a");
      await userEvent.click(remountedRetry);
      await waitFor(() =>
        expect(binding.auth.createSandbox).toHaveBeenCalledTimes(2),
      );
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
          "disabled",
          false,
        ),
      );
      const nextKey =
        binding.auth.createSandbox.mock.calls[1]?.[0].clientRequestId;
      expect(nextKey === firstKey).toBe(!advancesAttempt);
    },
  );
});
