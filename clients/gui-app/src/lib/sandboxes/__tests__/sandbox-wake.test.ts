import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostListItem,
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { SandboxCreditSource } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

const HOST_ID = "host-sbx-1";
const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
/** The wake's whole budget: the timeout its first lifecycle request is given. */
const WAKE_BUDGET_MS = 120_000;

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { warning: mocks.toastWarning, error: mocks.toastError },
}));
vi.mock("@/lib/host/runtime", () => ({
  getHostBindingSnapshot: () => mocks.binding,
}));
// The app-wide client the pick reads, free of the app's persistence and
// devtools wiring.
vi.mock("@/lib/query-client", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    }),
  };
});

import { queryClient } from "@/lib/query-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  startFiniteSandboxWake,
  startSandboxWake,
  wakeSandboxOnPick,
  wakeSandboxOnPickWithOutcome,
} from "@/lib/sandboxes/sandbox-wake";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

function sandboxOption(
  state: HostSandboxState,
  frozen: boolean,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: HOST_ID,
    kind: "sandbox",
    connectable: false,
    sandbox: {
      state,
      frozen,
      summary: sandboxSummaryFixture({ id: "sbx_1", hostId: HOST_ID, state }),
      ownerKind: "unknown",
      teamOwned: false,
    },
  });
}

function sandboxOptionWithEntry(
  state: HostSandboxState,
  frozen: boolean,
  entry: HostDirectoryEntry,
): HostScopeOption {
  return { ...sandboxOption(state, frozen), entry };
}

function pickerSandboxOption(
  summary: SandboxSummary,
  entry: HostDirectoryEntry | null,
  frozen: boolean,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: summary.hostId,
    kind: "sandbox",
    connectable: false,
    entry,
    sandbox: {
      state: summary.state,
      frozen,
      summary,
      ownerKind: "unknown",
      teamOwned: false,
    },
  });
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function expectWakeTermsRetry(binding: FakeSandboxBinding): void {
  expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  expect(mocks.toastError).toHaveBeenCalledWith("Couldn't wake this sandbox", {
    description: "Try again in a moment.",
  });
  expect(mocks.toastWarning).not.toHaveBeenCalled();
}

function listOf(row: Partial<SandboxSummary>) {
  return () =>
    Promise.resolve({
      kind: "ok" as const,
      response: {
        sandboxes: [
          sandboxSummaryFixture({ id: "sbx_1", hostId: HOST_ID, ...row }),
        ],
      },
    });
}

/**
 * Scripts the list: the row reads `asleep` until a verb has been sent, and
 * `awake` after, so the wake's poll lands on the first re-read.
 */
function scriptListUntilVerb(
  binding: FakeSandboxBinding,
  asleep: HostSandboxState,
): void {
  binding.auth.listSandboxes.mockImplementation(() =>
    listOf({
      state:
        binding.auth.runSandboxVerb.mock.calls.length > 0 ? "awake" : asleep,
    })(),
  );
}

/** Lets a wake's unscheduled awaits settle, runs its poll sleep, and lets the rest settle. */
async function settleWake(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.advanceTimersByTimeAsync(0);
}

/**
 * A lifecycle request that stays pending until the timeout it was passed has
 * elapsed, plus `lateMs`, then answers a network error: the abort the fetch
 * layer makes at that timeout (`lateMs` is how long after it the abort lands).
 */
function hangVerbUntilItsTimeout(
  binding: FakeSandboxBinding,
  lateMs: number,
): void {
  binding.auth.runSandboxVerb.mockImplementation(
    (_sandboxId, _verb, _gesture, timeoutMs) =>
      new Promise((resolve) => {
        setTimeout(
          () =>
            resolve({
              kind: "network-error",
              detail: "the request timed out",
            }),
          timeoutMs + lateMs,
        );
      }),
  );
}

function wakeMutations(): number {
  return queryClient.isMutating({
    mutationKey: sandboxMutationKeys.wake(HOST_ID),
  });
}

const WAKE_TERMS_VIEWER = "wake-terms-viewer";

function signInForWakeTerms(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: WAKE_TERMS_VIEWER,
      username: WAKE_TERMS_VIEWER,
    },
  });
}

function seedRegisteredHosts(
  binding: FakeSandboxBinding,
  item: HostListItem,
): void {
  signInForWakeTerms();
  queryClient.setQueryData<HostListResponse>(
    authQueryKeys.registeredHosts(binding.auth, WAKE_TERMS_VIEWER),
    { hosts: [item] },
  );
}

const PRICED_WAKE: SandboxSummary["priceMcPerHour"] = {
  awakeMc: 120,
  suspendedMc: 4,
  stoppedMc: 2,
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.binding = createFakeSandboxBinding();
  mocks.toastWarning.mockClear();
  mocks.toastError.mockClear();
});
afterEach(() => {
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  queryClient.clear();
  vi.useRealTimers();
});

describe("wakeSandboxOnPick", () => {
  it.each([true, false])(
    "checks transport support (%s) before opting in on a supported row",
    async (supported) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      binding.auth.supportsCapacityWait.mockReturnValue(supported);
      // A supported press is proved by its own reply and by the Awake after it.
      if (supported)
        binding.auth.runSandboxVerb.mockResolvedValue({
          kind: "ok",
          settled: false,
          state: null,
          wakeOperationId: OPERATION_A,
        });
      binding.auth.listSandboxes
        .mockImplementationOnce(
          listOf({ state: "suspended", capacityWaitSupported: true }),
        )
        .mockImplementation(
          listOf({
            state: "awake",
            ...(supported ? { wakeOperationId: OPERATION_A } : {}),
          }),
        );

      const wake = wakeSandboxOnPickWithOutcome(
        sandboxOption("suspended", false),
        "send",
      );
      await settleWake();

      expect(await wake).toEqual(
        supported
          ? { kind: "awake", wakeOperationId: OPERATION_A }
          : { kind: "awake" },
      );
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
        "sbx_1",
        "resume",
        supported ? { gesture: "send", waitForCapacity: true } : "send",
        WAKE_BUDGET_MS,
      );
    },
  );

  it("reads the list, then resumes a suspended sandbox and starts a stopped or released one", async () => {
    for (const [state, verb] of [
      ["suspended", "resume"],
      ["stopped", "start"],
      ["released", "start"],
    ] as const) {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      scriptListUntilVerb(binding, state);

      wakeSandboxOnPick(sandboxOption(state, false), null);
      await settleWake();

      expect(binding.auth.listSandboxes).toHaveBeenCalled();
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledWith(
        "sbx_1",
        verb,
        null,
        WAKE_BUDGET_MS,
      );
      // A woken host dials the moment the directory says so.
      expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
      expect(mocks.toastWarning).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
    }
  });

  it("hands the verb the gesture the pick came from", async () => {
    for (const gesture of ["open-terminal", "send", "open-files"] as const) {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      scriptListUntilVerb(binding, "suspended");

      wakeSandboxOnPick(sandboxOption("suspended", false), gesture);
      await settleWake();

      expect(binding.auth.runSandboxVerb).toHaveBeenCalledWith(
        "sbx_1",
        "resume",
        gesture,
        WAKE_BUDGET_MS,
      );
    }
  });

  it("keeps the first pick's gesture when a second pick joins the wake in flight", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValue(
      refusal(402, "insufficient_credit"),
    );

    wakeSandboxOnPick(sandboxOption("suspended", false), "open-terminal");
    wakeSandboxOnPick(sandboxOption("suspended", false), "send");
    await settleWake();

    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledWith(
      "sbx_1",
      "resume",
      "open-terminal",
      WAKE_BUDGET_MS,
    );
  });

  it("resumes once for two picks of one host while the first wake is in flight, and toasts the outcome once", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValue(
      refusal(402, "insufficient_credit"),
    );

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();

    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    expect(mocks.toastWarning).toHaveBeenCalledWith(
      "Not enough credits to wake this sandbox",
    );
    // Only the starter refreshed the directory.
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
  });

  it("names the credit shortfall rounded up, and none when the gate sent none", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const entry = sandboxHostEntry(HOST_ID, null);
    binding.directory.findById.mockReturnValue(entry);
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 10_100,
    });

    wakeSandboxOnPick(sandboxOptionWithEntry("suspended", false, entry), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      { description: "Add 11 credits, then try again." },
    );

    binding.auth.runSandboxVerb.mockResolvedValueOnce(
      refusal(402, "insufficient_credit"),
    );
    wakeSandboxOnPick(sandboxOptionWithEntry("suspended", false, entry), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      { description: "Add credits, then try again." },
    );
  });

  it.each<readonly [string, HostDirectoryEntry | null]>([
    ["no directory row for the host", null],
    ["a directory row with no owner", sandboxHostEntryWithoutOwner(HOST_ID)],
  ])(
    "does not offer a personal top-up in the wake toast with %s",
    async (_state, row) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      binding.directory.findById.mockReturnValue(row);
      binding.auth.listSandboxes.mockImplementation(
        listOf({ state: "suspended" }),
      );
      binding.auth.runSandboxVerb.mockResolvedValueOnce({
        ...refusal(402, "insufficient_credit"),
        shortfallMc: 10_100,
        creditSource: "personal",
      });

      const pick =
        row === null
          ? sandboxOption("suspended", false)
          : sandboxOptionWithEntry("suspended", false, row);
      wakeSandboxOnPick(pick, null);
      await settleWake();

      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Not enough credits to wake this sandbox",
      );
    },
  );

  it("names the pot a team sandbox's refused wake was checked against, in the line a row shows", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const entry = sandboxHostEntry(HOST_ID, { id: "team_1", name: "Acme" });
    binding.directory.findById.mockReturnValue(entry);
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    const refuseFrom = (creditSource: SandboxCreditSource) =>
      binding.auth.runSandboxVerb.mockResolvedValueOnce({
        ...refusal(402, "insufficient_credit"),
        shortfallMc: 120,
        creditSource,
      });

    refuseFrom("team-allowance");
    wakeSandboxOnPick(sandboxOptionWithEntry("suspended", false, entry), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      {
        description:
          "Your Acme allowance is short $0.12. $0.12 more wakes it for an hour.",
      },
    );

    refuseFrom("team");
    wakeSandboxOnPick(sandboxOptionWithEntry("suspended", false, entry), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      {
        description:
          "Acme's credits are short $0.12. $0.12 more wakes it for an hour.",
      },
    );
  });

  it("keeps a wake with no known owner to the title when the directory has no row", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 120,
      creditSource: "team-allowance",
    });

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
    );

    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: null,
      creditSource: "team",
    });
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
    );
  });

  it("keeps personal and generic add-credits wording for known balances", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const entry = sandboxHostEntry(HOST_ID, { id: "team_1", name: "Acme" });
    binding.directory.findById.mockReturnValue(entry);
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );

    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 10_100,
      creditSource: "personal",
    });
    wakeSandboxOnPick(sandboxOptionWithEntry("suspended", false, entry), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      { description: "Add 11 credits, then try again." },
    );

    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 10_100,
    });
    wakeSandboxOnPick(sandboxOptionWithEntry("suspended", false, entry), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      { description: "Add 11 credits, then try again." },
    );
  });

  it("starts a fresh wake for a pick made after the last one settled", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValue(
      refusal(402, "insufficient_credit"),
    );

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();

    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
    expect(mocks.toastWarning).toHaveBeenCalledTimes(2);
  });

  it("leaves a frozen sandbox, an awake one and a personal host alone", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;

    wakeSandboxOnPick(sandboxOption("suspended", true), null);
    wakeSandboxOnPick(sandboxOption("awake", false), null);
    wakeSandboxOnPick(hostScopeOptionFixture({ hostId: HOST_ID }), null);
    await settleWake();

    expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    expect(binding.directory.refresh).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(wakeMutations()).toBe(0);
  });

  it("reports a failed first list read as a failure to retry, never as a sandbox that no longer exists", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();

    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Couldn't wake this sandbox",
      { description: "Try again in a moment." },
    );
    // Not-wakeable's "It no longer exists." is a warning.
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("does nothing, and says nothing, for a wake with no host binding", async () => {
    mocks.binding = null;

    const wake = wakeSandboxOnPickWithOutcome(
      sandboxOption("suspended", false),
      "open-terminal",
    );
    expect(wakeMutations()).toBe(0);
    expect(await wake).toBeNull();

    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(
      queryClient
        .getMutationCache()
        .findAll({ mutationKey: sandboxMutationKeys.wake(HOST_ID) }),
    ).toEqual([]);
  });

  it("runs under the host's wake mutation key while it is under way, so a tile can show Resuming", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    scriptListUntilVerb(binding, "suspended");
    expect(wakeMutations()).toBe(0);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    // Past the first reads, parked on the poll sleep.
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBeGreaterThan(0);

    await settleWake();
    expect(wakeMutations()).toBe(0);
  });

  it("lets the cache collect the wake's mutation once it settles, because nothing observes it any more", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    scriptListUntilVerb(binding, "suspended");
    const findWakes = () =>
      queryClient
        .getMutationCache()
        .findAll({ mutationKey: sandboxMutationKeys.wake(HOST_ID) });

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();

    const settled = findWakes();
    expect(settled).toHaveLength(1);
    expect(settled[0].state.status).toBe("success");

    // A mutation's observer list is private, so the unsubscribe is read
    // through what it causes: the cache removes a settled mutation only once
    // no observer is left, after its gc window.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(findWakes()).toEqual([]);
  });

  it("keeps a wake pending beyond 120 seconds until the row provider's 300 second budget", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended", wakeBudgetMs: 300_000 }),
    );
    hangVerbUntilItsTimeout(binding, 0);
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(wakeMutations()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(179_999);
    expect(mocks.toastError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);
  });

  it("fails a wake whose lifecycle verb never answers once the 120 s budget is spent, then lets the next pick start afresh", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    // The verb's own request outlives the whole budget, and is aborted at it.
    hangVerbUntilItsTimeout(binding, 0);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    // A second pick while it is pending joins it: one verb, one outcome.
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(wakeMutations()).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Couldn't wake this sandbox",
      { description: "Try again in a moment." },
    );
    expect(wakeMutations()).toBe(0);

    // The timed-out wake, its request aborted, no longer holds the host: a new
    // pick sends a verb.
    scriptListUntilVerb(binding, "suspended");
    binding.auth.runSandboxVerb.mockReset();
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: true,
      state: "awake",
    });
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("leaves no budget timer running once a wake has its answer", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    scriptListUntilVerb(binding, "suspended");

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    // The one timer left is the mutation cache's own gc timer for the settled
    // wake; an uncancelled 120 s budget would make it two.
    expect(vi.getTimerCount()).toBe(1);
    // Past the cache's gc window that one is gone too.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});

describe("wakeSandboxOnPick picker wake terms", () => {
  it("refuses a verb when the list row no longer matches the pick's wake terms", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const entry = sandboxHostEntry(HOST_ID, { id: "team_1", name: "Acme" });
    const item = sandboxHostListItemFixture(HOST_ID, "suspended", false);
    binding.directory.findById.mockReturnValue(entry);
    seedRegisteredHosts(binding, item);
    const pick = pickerSandboxOption(
      sandboxSummaryFixture({
        id: "sbx_1",
        hostId: HOST_ID,
        state: "suspended",
        priceMcPerHour: PRICED_WAKE,
      }),
      entry,
      false,
    );
    binding.auth.listSandboxes.mockImplementation(
      listOf({
        state: "suspended",
        priceMcPerHour: { awakeMc: 150, suspendedMc: 4, stoppedMc: 2 },
      }),
    );

    const outcome = await wakeSandboxOnPickWithOutcome(pick, "open-terminal");

    expect(outcome?.kind).toBe("failed");
    expectWakeTermsRetry(binding);
  });

  it("sends the verb when the pick's wake terms still match the live row", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const entry = sandboxHostEntry(HOST_ID, null);
    seedRegisteredHosts(
      binding,
      sandboxHostListItemFixture(HOST_ID, "suspended", false),
    );
    binding.directory.findById.mockReturnValue(entry);
    scriptListUntilVerb(binding, "suspended");

    const wake = wakeSandboxOnPickWithOutcome(
      sandboxOptionWithEntry("suspended", false, entry),
      "open-terminal",
    );
    await settleWake();

    expect(await wake).toEqual({ kind: "awake" });
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});

describe("startSandboxWake", () => {
  it("resumes a suspended sandbox without comparing a picker offer", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    scriptListUntilVerb(binding, "suspended");

    const outcomePromise = startSandboxWake(
      queryClient,
      getHostBindingSnapshot(),
      HOST_ID,
      "send",
    );
    await settleWake();
    const outcome = await outcomePromise;

    expect(outcome?.kind).toBe("awake");
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledWith(
      "sbx_1",
      "resume",
      "send",
      WAKE_BUDGET_MS,
    );
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("still sends a verb when a picker would have refused a higher live price", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const entry = sandboxHostEntry(HOST_ID, { id: "team_1", name: "Acme" });
    binding.directory.findById.mockReturnValue(entry);
    seedRegisteredHosts(
      binding,
      sandboxHostListItemFixture(HOST_ID, "suspended", false),
    );
    binding.auth.listSandboxes.mockImplementation(() =>
      listOf({
        state:
          binding.auth.runSandboxVerb.mock.calls.length > 0
            ? "awake"
            : "suspended",
        priceMcPerHour: { awakeMc: 150, suspendedMc: 4, stoppedMc: 2 },
      })(),
    );
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: true,
      state: "awake",
    });

    const outcomePromise = startSandboxWake(
      queryClient,
      getHostBindingSnapshot(),
      HOST_ID,
      null,
    );
    await settleWake();
    const outcome = await outcomePromise;

    expect(outcome?.kind).toBe("awake");
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });
});

describe("wakeSandboxOnPick when the lifecycle request hangs", () => {
  // A wake still pending when a test ends would hold its host in the module's
  // in-flight map and be joined by the next test's pick: run every clock out.
  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(300_000);
  });

  function hungHost(lateMs: number): FakeSandboxBinding {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    hangVerbUntilItsTimeout(binding, lateMs);
    return binding;
  }

  it("answers timed out at 120 s, and the request was handed that same 120 s to live", async () => {
    const binding = hungHost(0);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledWith(
      "sbx_1",
      "resume",
      null,
      120_000,
    );

    await vi.advanceTimersByTimeAsync(119_999);
    expect(mocks.toastError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Couldn't wake this sandbox",
      { description: "Try again in a moment." },
    );
  });

  it("joins a retry made before the timeout: one request, whatever the wake has waited", async () => {
    const binding = hungHost(0);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("joins a retry made after the wake timed out but before its request settled: still one request", async () => {
    // The abort lands 5 s after the budget is spent.
    const binding = hungHost(5_000);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    // Past the first reads, so the budget starts at t = 0.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(mocks.toastError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);

    // Nothing is sent into the first request's transition.
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("starts a fresh wake for a retry made once the request has settled, with a full budget again", async () => {
    const binding = hungHost(5_000);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    // Past the first reads, so the budget starts at t = 0.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(125_000);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
    expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
      2,
      "sbx_1",
      "resume",
      null,
      120_000,
    );
  });
});

// A wake can outlive a sign-out and a sign-in as someone else. It then stops
// reading the list under the new account's bearer, and reports and refreshes
// nothing: its outcome belongs to the account that started it.
describe("wakeSandboxOnPick across accounts", () => {
  const REGISTERED_HOSTS_KEY = ["auth", "registered-hosts"];

  function signInAs(userId: string): void {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
  }

  let invalidate: MockInstance<QueryClient["invalidateQueries"]>;

  beforeEach(() => {
    invalidate = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined);
    signInAs("user-a");
  });
  afterEach(async () => {
    // Runs any wake still polling out to its end, so none leaks into the next
    // test through the module-level map of wakes in flight.
    await vi.advanceTimersByTimeAsync(300_000);
    invalidate.mockRestore();
  });

  function expectNothingReported(binding: FakeSandboxBinding): void {
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(binding.directory.refresh).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  }

  it("started as A, stops reading the list once B is signed in, and reports nothing", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    // The first read and the verb are done; the wake is waiting to poll.
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

    signInAs("user-b");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expectNothingReported(binding);
    expect(wakeMutations()).toBe(0);
  });

  it("started as A, does not call the sandbox gone when B signs in during a poll whose answer lacks the row", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const poll = deferred<SandboxListFetchResult>();
    binding.auth.listSandboxes
      .mockImplementationOnce(listOf({ state: "suspended" }))
      .mockImplementationOnce(() => poll.promise);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    // The verb was sent and the poll is in flight.
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);

    signInAs("user-b");
    poll.resolve({ kind: "ok", response: { sandboxes: [] } });
    await vi.advanceTimersByTimeAsync(0);

    expectNothingReported(binding);
    expect(wakeMutations()).toBe(0);
  });

  it("started as A, toasts no credit shortfall when B is signed in by the time the gate answers", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    const verb = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockImplementation(() => verb.promise);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

    signInAs("user-b");
    verb.resolve(refusal(402, "insufficient_credit"));
    await vi.advanceTimersByTimeAsync(0);

    expectNothingReported(binding);
    expect(wakeMutations()).toBe(0);
  });

  it("started as A, reports nothing when A is signed in again after B, and stops reading the list", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);

    signInAs("user-b");
    binding.signIn.accountGeneration += 1;
    signInAs("user-a");
    binding.signIn.accountGeneration += 1;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expectNothingReported(binding);
    expect(wakeMutations()).toBe(0);
  });

  it("after a fenced wake, a pick under B for the same host starts fresh instead of joining it", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    // Asleep until the second verb: A's wake never gets to see it awake.
    binding.auth.listSandboxes.mockImplementation(() =>
      listOf({
        state:
          binding.auth.runSandboxVerb.mock.calls.length >= 2
            ? "awake"
            : "suspended",
      })(),
    );

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    signInAs("user-b");
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(wakeMutations()).toBe(0);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expectNothingReported(binding);

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);

    // It read the list again and sent its own verb, rather than awaiting the
    // fenced wake's outcome.
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(0);
    // B's wake is B's: it refreshes the directory, and A's did not.
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("a pick under B while A's wake is still polling starts B's own wake instead of joining A's, and A's fenced wake toasts nothing", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const poll = deferred<SandboxListFetchResult>();
    binding.auth.listSandboxes
      .mockImplementationOnce(listOf({ state: "suspended" }))
      .mockImplementationOnce(() => poll.promise)
      .mockImplementation(() =>
        listOf({
          state:
            binding.auth.runSandboxVerb.mock.calls.length >= 2
              ? "awake"
              : "suspended",
        })(),
      );

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    // A's verb was sent and A's next list read is in flight.
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);

    signInAs("user-b");
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);

    // B's own attempt read the list and, the row being asleep, sent its own verb.
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);

    // A's read lands late; the fence ends A's wake without a word.
    poll.resolve({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_1",
            hostId: HOST_ID,
            state: "suspended",
          }),
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(0);

    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    // Only B's wake refreshed.
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);
  });

  it("control: with the same account throughout, the outcome is toasted and the directory and host list are refreshed", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const entry = sandboxHostEntry(HOST_ID, null);
    binding.directory.findById.mockReturnValue(entry);
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValue(
      refusal(402, "insufficient_credit"),
    );

    wakeSandboxOnPick(sandboxOptionWithEntry("suspended", false, entry), null);
    await settleWake();

    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    expect(mocks.toastWarning).toHaveBeenCalledWith(
      "Not enough credits to wake this sandbox",
      { description: "Add credits, then try again." },
    );
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: REGISTERED_HOSTS_KEY });
  });

  it.each([
    [
      "stopped",
      "start:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Try again in a few minutes.",
    ],
    ["stopped", "start:provider-capacity", null],
    [
      "suspended",
      "resume:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Try again in a few minutes.",
    ],
  ] as const)(
    "reports a typed refusal when picking a %s sandbox for %s",
    async (state, failureCode, message) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      binding.auth.listSandboxes.mockImplementation(listOf({ state }));
      binding.auth.runSandboxVerb.mockResolvedValue({
        ...refusal(502, "provider_failed"),
        failureCode,
      });

      wakeSandboxOnPick(sandboxOption(state, false), null);
      await settleWake();

      if (message === null) {
        expect(mocks.toastError).toHaveBeenCalledWith(
          "Couldn't wake this sandbox",
          { description: "Try again in a moment." },
        );
      } else {
        expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(message);
      }
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
        "sbx_1",
        state === "stopped" ? "start" : "resume",
        null,
        WAKE_BUDGET_MS,
      );
    },
  );

  it("control: with the same account throughout, a wake that finds the sandbox awake refreshes and says nothing", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    scriptListUntilVerb(binding, "suspended");

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();

    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: REGISTERED_HOSTS_KEY });
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});

describe("startSandboxWake reporting the wake's identity", () => {
  function supportedBinding(onWakeIdentity: (id: string | null) => boolean) {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const runtime = getHostBindingSnapshot();
    if (runtime === null) throw new Error("Missing test host binding");
    return { binding, wired: { ...runtime, onWakeIdentity } };
  }

  it.each([
    { state: "suspended", lastTransitionAt: 5001, presses: 0 },
    { state: "stopped", lastTransitionAt: 5000, presses: 0 },
    { state: "suspended", lastTransitionAt: 5000, presses: 1 },
  ] as const)(
    "uses only the accepted resting offer on the first read ($state at $lastTransitionAt)",
    async ({ state, lastTransitionAt, presses }) => {
      const { binding, wired } = supportedBinding(() => true);
      const target = sandboxSummaryFixture({
        id: "sbx_1",
        hostId: HOST_ID,
        state: "suspended",
        lastTransitionAt: 5000,
        capacityWaitSupported: true,
      });
      binding.auth.listSandboxes
        .mockImplementationOnce(listOf({ ...target, state, lastTransitionAt }))
        .mockImplementation(
          listOf({
            ...target,
            state: "awake",
            lastTransitionAt: 6000,
            wakeOperationId: OPERATION_A,
          }),
        );
      binding.auth.runSandboxVerb.mockResolvedValue({
        kind: "ok",
        settled: false,
        state: null,
        wakeOperationId: OPERATION_A,
      });
      const wake = startSandboxWake(
        queryClient,
        { ...wired, target },
        HOST_ID,
        "send",
      );
      await settleWake();
      const outcome = await wake;
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(presses);
      if (presses === 1)
        expect(outcome).toMatchObject({
          kind: "awake",
          wakeOperationId: OPERATION_A,
        });
      else expect(outcome?.kind).not.toBe("awake");
    },
  );

  it("reports a pending proof before the supported press goes out, then the id its reply proves", async () => {
    const events: (string | null)[] = [];
    const { binding, wired } = supportedBinding((id) => {
      events.push(id);
      return true;
    });
    binding.auth.runSandboxVerb.mockImplementation(() => {
      events.push("verb");
      return Promise.resolve({
        kind: "ok",
        settled: false,
        state: null,
        wakeOperationId: OPERATION_A,
      });
    });
    binding.auth.listSandboxes
      .mockImplementationOnce(
        listOf({ state: "suspended", capacityWaitSupported: true }),
      )
      .mockImplementation(
        listOf({ state: "awake", wakeOperationId: OPERATION_A }),
      );

    const wake = startSandboxWake(queryClient, wired, HOST_ID, "send");
    await settleWake();

    expect(await wake).toEqual({ kind: "awake", wakeOperationId: OPERATION_A });
    expect(events).toEqual([null, "verb", OPERATION_A]);
  });

  it("sends no verb when the pending proof cannot be saved", async () => {
    const { binding, wired } = supportedBinding(() => false);
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended", capacityWaitSupported: true }),
    );

    void startSandboxWake(queryClient, wired, HOST_ID, "send");
    await settleWake();

    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it.each([
    { name: "the first", withdrawn: 0, at: "null" },
    { name: "the second", withdrawn: 1, at: "null" },
    { name: "the first", withdrawn: 0, at: "A" },
    { name: "the second", withdrawn: 1, at: "A" },
  ] as const)(
    "gives two listeners on one held POST the same proof, and $name listener's withdrawal at $at never stops the survivor",
    async ({ withdrawn, at }) => {
      const events: (string | null)[][] = [[], []];
      const listener =
        (index: number) =>
        (id: string | null): boolean => {
          events[index].push(id);
          if (index !== withdrawn) return true;
          // Withdrawn at the pending proof, or only once A's proof arrives.
          return at === "A" && id === null;
        };
      const first = supportedBinding(listener(0));
      const post = deferred<SandboxLifecycleVerbFetchResult>();
      first.binding.auth.runSandboxVerb.mockReturnValue(post.promise);
      first.binding.auth.listSandboxes
        .mockImplementationOnce(
          listOf({ state: "suspended", capacityWaitSupported: true }),
        )
        .mockImplementation(
          listOf({ state: "awake", wakeOperationId: OPERATION_A }),
        );

      const wakes = [
        startSandboxWake(queryClient, first.wired, HOST_ID, "send"),
        startSandboxWake(
          queryClient,
          { ...first.wired, onWakeIdentity: listener(1) },
          HOST_ID,
          "send",
        ),
      ];
      await settleWake();
      post.resolve({
        kind: "ok",
        settled: false,
        state: null,
        wakeOperationId: OPERATION_A,
      });
      await settleWake();

      const survivor = 1 - withdrawn;
      expect(await wakes[survivor]).toEqual({
        kind: "awake",
        wakeOperationId: OPERATION_A,
      });
      expect((await wakes[withdrawn])?.kind).not.toBe("awake");
      expect(events[survivor].at(-1)).toBe(OPERATION_A);
      if (at === "null") expect(events[withdrawn]).not.toContain(OPERATION_A);
      expect(first.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    },
  );

  it("joins an active queue for A with no verb, reporting only A", async () => {
    const reported: (string | null)[] = [];
    const { binding, wired } = supportedBinding((id) => {
      reported.push(id);
      return true;
    });
    binding.auth.listSandboxes
      .mockImplementationOnce(
        listOf({
          state: "starting",
          capacityWaitSupported: true,
          wakeOperationId: OPERATION_A,
          capacityWait: { operationId: OPERATION_A, since: 1 },
        }),
      )
      .mockImplementation(
        listOf({ state: "awake", wakeOperationId: OPERATION_A }),
      );

    const wake = startSandboxWake(queryClient, wired, HOST_ID, "send");
    await settleWake();

    expect(await wake).toEqual({ kind: "awake", wakeOperationId: OPERATION_A });
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    expect(reported).toEqual([OPERATION_A]);
  });
});

describe("a human wake joining an automatic finite flight", () => {
  const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";

  /**
   * The automatic finite wake's first list read is held and its POST is under
   * the test's control; a person's wake, which reports its identity, joins it
   * before the read answers. `settle` releases everything held and waits for
   * both attempts, so an assertion never runs with a flight still pending.
   */
  async function joinFlight(
    initial: Partial<SandboxSummary>,
    laterList: Partial<SandboxSummary>,
  ) {
    const events: (string | null)[] = [];
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const runtime = getHostBindingSnapshot();
    if (runtime === null) throw new Error("Missing test host binding");
    const firstRead = deferred<SandboxListFetchResult>();
    const post = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.listSandboxes
      .mockReturnValueOnce(firstRead.promise)
      .mockImplementation(listOf(laterList));
    binding.auth.runSandboxVerb.mockReturnValue(post.promise);

    const finite = startFiniteSandboxWake(
      queryClient,
      { auth: runtime.auth, directory: runtime.directory },
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(0);
    const human = startSandboxWake(
      queryClient,
      {
        ...runtime,
        onWakeIdentity: (id) => {
          events.push(id);
          return true;
        },
      },
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(0);
    const eventsAtJoin = [...events];
    return {
      binding,
      events,
      eventsAtJoin,
      async settle(reply: SandboxLifecycleVerbFetchResult) {
        firstRead.resolve({
          kind: "ok",
          response: {
            sandboxes: [
              sandboxSummaryFixture({
                id: "sbx_1",
                hostId: HOST_ID,
                state: "stopped",
                ...initial,
              }),
            ],
          },
        });
        post.resolve(reply);
        await settleWake();
        return { human: await human, finite: await finite };
      },
    };
  }

  const CAPABLE = { capacityWaitSupported: true } as const;

  it.each([
    {
      name: "a 409 conflict, then B's Awake",
      reply: refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
      later: { state: "awake" as const, wakeOperationId: OPERATION_B },
      finiteAwake: true,
    },
    {
      name: "a 409 conflict, then an unmarked Awake",
      reply: refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
      later: { state: "awake" as const },
      finiteAwake: true,
    },
    {
      name: "a lost answer, then B's Awake",
      reply: { kind: "network-error" as const, detail: "offline" },
      later: { state: "awake" as const, wakeOperationId: OPERATION_B },
      finiteAwake: false,
    },
    {
      name: "a successful POST with no id, then B's Awake",
      reply: { kind: "ok" as const, settled: false, state: null },
      later: { state: "awake" as const, wakeOperationId: OPERATION_B },
      finiteAwake: false,
    },
  ])(
    "denies the human after $name, without a second verb",
    async ({ reply, later, finiteAwake }) => {
      const flight = await joinFlight(CAPABLE, later);

      const { human, finite } = await flight.settle(reply);

      expect(flight.eventsAtJoin).toEqual([null]);
      expect(flight.events).not.toContain(OPERATION_B);
      expect(human?.kind).not.toBe("awake");
      if (finiteAwake) expect(finite).toMatchObject({ kind: "awake" });
      expect(flight.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    },
  );

  it("attributes the human's wait to the finite POST's own A once the list shows Awake A", async () => {
    const flight = await joinFlight(CAPABLE, {
      state: "awake",
      wakeOperationId: OPERATION_A,
    });

    const { human } = await flight.settle({
      kind: "ok",
      settled: false,
      state: null,
      wakeOperationId: OPERATION_A,
    });

    expect(human).toEqual({ kind: "awake", wakeOperationId: OPERATION_A });
    expect(flight.events.at(-1)).toBe(OPERATION_A);
    expect(flight.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("denies the human when the identified A reaches Awake with its settings not applied", async () => {
    const flight = await joinFlight(CAPABLE, {
      state: "awake",
      wakeOperationId: OPERATION_A,
      guestConfigured: false,
    });

    const { human } = await flight.settle({
      kind: "ok",
      settled: false,
      state: null,
      wakeOperationId: OPERATION_A,
    });

    expect(human?.kind).not.toBe("awake");
  });

  it("leaves a legacy server that marks no operation unchanged: the human's wake is awake with no id", async () => {
    const flight = await joinFlight({}, { state: "awake" });

    const { human } = await flight.settle({
      kind: "ok",
      settled: true,
      state: "awake",
    });

    expect(human).toEqual({ kind: "awake" });
    expect(flight.events.every((id) => id === null)).toBe(true);
    expect(flight.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("joins an already-active listed A with no verb and reports only A", async () => {
    const flight = await joinFlight(
      {
        ...CAPABLE,
        state: "starting",
        wakeOperationId: OPERATION_A,
        capacityWait: { operationId: OPERATION_A, since: 1 },
      },
      { state: "awake", wakeOperationId: OPERATION_A },
    );

    const { human } = await flight.settle({
      kind: "network-error",
      detail: "no verb expected",
    });

    expect(human).toEqual({ kind: "awake", wakeOperationId: OPERATION_A });
    expect(flight.events.filter((id) => id !== null)).toEqual([OPERATION_A]);
    expect(flight.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });
});

describe("an automatic caller joining a person's renewable flight, and the cutoff clock", () => {
  const SINCE = 1_791_000_010_000;
  const queued = (operationId: string): Partial<SandboxSummary> => ({
    state: "starting",
    capacityWaitSupported: true,
    wakeOperationId: operationId,
    lastTransitionAt: SINCE + 1,
    capacityWait: { operationId, since: SINCE },
  });

  /** A capable binding whose first read is a resting capable row and whose later reads follow `rows`. */
  function capable(rows: () => Partial<SandboxSummary>) {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const runtime = getHostBindingSnapshot();
    if (runtime === null) throw new Error("Missing test host binding");
    binding.auth.listSandboxes
      .mockImplementationOnce(
        listOf({ state: "stopped", capacityWaitSupported: true }),
      )
      .mockImplementation(() => listOf(rows())());
    return { binding, runtime };
  }

  it.each([
    {
      name: "a queue that outlasts the finite limit",
      awakeAt: 3 * WAKE_BUDGET_MS,
      finiteAwake: false,
    },
    { name: "a flight that ends in time", awakeAt: 30_000, finiteAwake: true },
  ])(
    "gives the joining automatic caller its own finite limit over $name, while the person's wait still succeeds",
    async ({ awakeAt, finiteAwake }) => {
      const begin = Date.now();
      const { binding, runtime } = capable(() =>
        Date.now() - begin < awakeAt
          ? queued(OPERATION_A)
          : {
              state: "awake",
              wakeOperationId: OPERATION_A,
              lastTransitionAt: SINCE + 2,
            },
      );
      binding.auth.runSandboxVerb.mockResolvedValue({
        kind: "ok",
        settled: false,
        state: null,
        wakeOperationId: OPERATION_A,
      });
      const resolvedAt: Record<"human" | "finite", number> = {
        human: Infinity,
        finite: Infinity,
      };
      const human = startSandboxWake(
        queryClient,
        runtime,
        HOST_ID,
        "send",
      ).then((outcome) => {
        resolvedAt.human = Date.now() - begin;
        return outcome;
      });
      await vi.advanceTimersByTimeAsync(10_000);
      const finite = startFiniteSandboxWake(
        queryClient,
        { auth: runtime.auth, directory: runtime.directory },
        HOST_ID,
        "send",
      ).then((outcome) => {
        resolvedAt.finite = Date.now() - begin;
        return outcome;
      });
      await vi.advanceTimersByTimeAsync(4 * WAKE_BUDGET_MS);
      const [humanOutcome, finiteOutcome] = await Promise.all([human, finite]);

      expect(humanOutcome).toEqual({
        kind: "awake",
        wakeOperationId: OPERATION_A,
      });
      expect(finiteOutcome?.kind === "awake").toBe(finiteAwake);
      if (!finiteAwake) {
        // It waited out its own whole budget from the join, not a refusal at once.
        expect(resolvedAt.finite).toBeGreaterThanOrEqual(
          10_000 + WAKE_BUDGET_MS,
        );
        expect(resolvedAt.finite).toBeLessThan(
          10_000 + WAKE_BUDGET_MS + 10_000,
        );
        expect(resolvedAt.finite).toBeLessThan(resolvedAt.human);
      }
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
    },
  );

  it("refuses a late POST answer past the original request cutoff as proof of A, even while its queue renews", async () => {
    let awake = false;
    const { binding, runtime } = capable(() =>
      awake
        ? {
            state: "awake",
            wakeOperationId: OPERATION_A,
            lastTransitionAt: SINCE + 2,
          }
        : queued(OPERATION_A),
    );
    const post = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(post.promise);
    const proofs: (string | null)[] = [];

    const human = startSandboxWake(
      queryClient,
      {
        ...runtime,
        onWakeIdentity: (id) => {
          proofs.push(id);
          return true;
        },
      },
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(10_000);
    // The wall clock passes the first request's cutoff before any timer runs.
    vi.setSystemTime(Date.now() + WAKE_BUDGET_MS - 10_000 + 1);
    post.resolve({
      kind: "ok",
      settled: false,
      state: null,
      wakeOperationId: OPERATION_A,
    });
    awake = true;
    await vi.advanceTimersByTimeAsync(2 * WAKE_BUDGET_MS);
    const outcome = await human;

    expect(outcome?.kind).not.toBe("awake");
    expect(proofs).not.toContain(OPERATION_A);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
  });

  it("does not release a supported press whose final Awake A row changed environment", async () => {
    const { binding, runtime } = capable(() => ({}));
    binding.auth.listSandboxes.mockReset();
    binding.auth.listSandboxes
      .mockImplementationOnce(
        listOf({
          state: "stopped",
          capacityWaitSupported: true,
          environmentId: "env-offered",
        }),
      )
      .mockImplementation(
        listOf({
          state: "awake",
          capacityWaitSupported: true,
          wakeOperationId: OPERATION_A,
          lastTransitionAt: SINCE + 2,
          environmentId: "env-changed",
        }),
      );
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: null,
      wakeOperationId: OPERATION_A,
    });

    const human = startSandboxWake(queryClient, runtime, HOST_ID, "send");
    await settleWake();
    const outcome = await human;

    expect(outcome?.kind).not.toBe("awake");
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
  });

  it("denies a human who joins offering a different wake B while the original flight's A succeeds, with one verb", async () => {
    const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
    let awake = false;
    const { binding, runtime } = capable(() =>
      awake
        ? {
            state: "awake",
            wakeOperationId: OPERATION_A,
            lastTransitionAt: SINCE + 2,
          }
        : queued(OPERATION_A),
    );
    const post = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(post.promise);
    const offered = (operationId: string) =>
      sandboxSummaryFixture({
        id: "sbx_1",
        hostId: HOST_ID,
        ...queued(operationId),
      });

    const original = startSandboxWake(queryClient, runtime, HOST_ID, "send");
    await vi.advanceTimersByTimeAsync(0);
    const joinedA = startSandboxWake(
      queryClient,
      { ...runtime, offered: offered(OPERATION_A) },
      HOST_ID,
      "send",
    );
    const joinedB = startSandboxWake(
      queryClient,
      { ...runtime, offered: offered(OPERATION_B) },
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(0);
    post.resolve({
      kind: "ok",
      settled: false,
      state: null,
      wakeOperationId: OPERATION_A,
    });
    awake = true;
    await settleWake();
    const [first, withA, withB] = await Promise.all([
      original,
      joinedA,
      joinedB,
    ]);

    expect(first).toEqual({ kind: "awake", wakeOperationId: OPERATION_A });
    expect(withA).toEqual({ kind: "awake", wakeOperationId: OPERATION_A });
    expect(withB?.kind).not.toBe("awake");
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
  });

  it.each([
    { name: "settings not applied", guestConfigured: false, awake: false },
    {
      name: "settings delivery unreported",
      guestConfigured: null,
      awake: true,
    },
  ])(
    "judges an Awake row with no wake id and $name",
    async ({ guestConfigured, awake }) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      binding.auth.listSandboxes.mockImplementation(() =>
        listOf({
          state:
            binding.auth.runSandboxVerb.mock.calls.length > 0
              ? "awake"
              : "stopped",
          guestConfigured,
        })(),
      );
      const runtime = getHostBindingSnapshot();
      if (runtime === null) throw new Error("Missing test host binding");

      const wake = startSandboxWake(queryClient, runtime, HOST_ID, "send");
      await settleWake();
      const outcome = await wake;

      expect(outcome?.kind === "awake").toBe(awake);
    },
  );
});
