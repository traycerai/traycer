import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostListItem,
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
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
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";

const HOST_ID = "host-sbx-1";
/** The wake's whole budget: the timeout its first lifecycle request is given. */
const WAKE_BUDGET_MS = 120_000;
/** Longer than a catch-up can run: its 2 minutes and one last pause. */
const PAST_CATCH_UP_MS = 122_000;
/** A catch-up's reads before the 2 s pace, and those at it up to 119.5 s. */
const QUICK_READS = 4;
const PACED_READS = 57;
/** The last paced read of a catch-up that began at 0. */
const LAST_PACED_READ_MS = 119_500;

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

import * as remote from "@traycer-clients/shared/host-transport/remote/index";
import {
  ringCloudRecoveryHolds,
  ringHoldsFor,
} from "@/hooks/host/use-cloud-recovery-ring";
import {
  sandboxRowQueryOptions,
  sandboxListQueryOptions,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { queryClient } from "@/lib/query-client";
import { refreshDirectoryPaced } from "@/lib/host/paced-directory-refresh";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import {
  followPressedWake,
  startSandboxWake,
  wakeSandboxOnPick,
  wakeSandboxOnPickAndReach,
  wakeSandboxOnPickWithNotice,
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
      registryState: state,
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
      registryState: summary.state,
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

function catchUps(hostId: string): number {
  return queryClient.isMutating({
    mutationKey: sandboxMutationKeys.wakeCatchUp(hostId),
  });
}

function signInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

function signInForWakeTerms(): void {
  signInAs(WAKE_TERMS_VIEWER);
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
      binding.auth.listSandboxes
        .mockImplementationOnce(
          listOf({ state: "suspended", capacityWaitSupported: true }),
        )
        .mockImplementation(listOf({ state: "awake" }));

      const wake = wakeSandboxOnPickWithOutcome(
        sandboxOption("suspended", false),
        "send",
      );
      await settleWake();

      expect(await wake).toEqual({ kind: "awake" });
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
    await vi.advanceTimersByTimeAsync(500);
    // The timers left are the mutation cache's own gc timers for the settled
    // wake and host list catch-up; an uncancelled 120 s budget would make three.
    expect(vi.getTimerCount()).toBe(2);
    // Past the cache's gc window those are gone too.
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

  /**
   * A pick whose offer no longer matches the live row, with its first list
   * read held until `answerFirstRead`; later reads answer the same row, awake
   * once a verb was sent.
   */
  function stalePick(): {
    readonly binding: FakeSandboxBinding;
    readonly pick: HostScopeOption;
    readonly answerFirstRead: () => Promise<void>;
  } {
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
    const repriced = { awakeMc: 150, suspendedMc: 4, stoppedMc: 2 };
    const firstRead = deferred<SandboxListFetchResult>();
    binding.auth.listSandboxes
      .mockImplementationOnce(() => firstRead.promise)
      .mockImplementation(() =>
        listOf({
          state:
            binding.auth.runSandboxVerb.mock.calls.length > 0
              ? "awake"
              : "suspended",
          priceMcPerHour: repriced,
        })(),
      );
    return {
      binding,
      pick,
      answerFirstRead: async () => {
        firstRead.resolve(
          await listOf({ state: "suspended", priceMcPerHour: repriced })(),
        );
      },
    };
  }

  const TERMS_CHANGED = {
    kind: "failed",
    detail: "the selected sandbox's wake terms changed",
  };

  it("wakes a Send that joined a pick the pick's own terms then refused", async () => {
    const { binding, pick, answerFirstRead } = stalePick();

    const picked = wakeSandboxOnPickWithOutcome(pick, "open-terminal");
    await vi.advanceTimersByTimeAsync(0);
    const send = startSandboxWake(
      queryClient,
      getHostBindingSnapshot(),
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(0);
    await answerFirstRead();
    await settleWake();

    expect(await picked).toEqual(TERMS_CHANGED);
    expect(await send).toEqual({ kind: "awake" });
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
      "sbx_1",
      "resume",
      "send",
      WAKE_BUDGET_MS,
    );
  });

  it("reports a stale offer's refusal once when a second pick on it joined the first", async () => {
    const { binding, pick, answerFirstRead } = stalePick();

    const first = wakeSandboxOnPickWithOutcome(pick, "open-terminal");
    await vi.advanceTimersByTimeAsync(0);
    const second = wakeSandboxOnPickWithOutcome(pick, "open-terminal");
    await vi.advanceTimersByTimeAsync(0);
    await answerFirstRead();
    await settleWake();

    expect(await first).toEqual(TERMS_CHANGED);
    expect(await second).toEqual(TERMS_CHANGED);
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls).toEqual([
      ["Couldn't wake this sandbox", { description: "Try again in a moment." }],
    ]);
  });

  it("reports a stale offer's refusal once when the second pick next joined a Pool start that then ended", async () => {
    const { binding, pick, answerFirstRead } = stalePick();
    const poolRead = deferred<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockImplementationOnce(() => poolRead.promise);
    const entry = sandboxHostEntry(HOST_ID, { id: "team_1", name: "Acme" });
    if (entry.sandbox === null)
      throw new Error("Expected a sandbox directory row");
    const suspendedEntry = {
      ...entry,
      sandbox: { ...entry.sandbox, state: "suspended" as const },
    };
    let poolCurrent = true;

    const first = wakeSandboxOnPickWithOutcome(pick, "open-terminal");
    await vi.advanceTimersByTimeAsync(0);
    // The Pool start joins the first pick; it has no offer of its own.
    const pool = wakeSandboxOnPickWithNotice(
      suspendedEntry,
      sandboxSummaryFixture({
        id: "sbx_1",
        hostId: HOST_ID,
        state: "suspended",
      }),
      (show) => show(),
      () => poolCurrent,
    );
    await vi.advanceTimersByTimeAsync(0);
    const second = wakeSandboxOnPickWithOutcome(pick, "open-terminal");
    await vi.advanceTimersByTimeAsync(0);
    // The first pick's terms refuse the wake. The Pool start wakes for itself,
    // and the second pick joins that wake.
    await answerFirstRead();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    // The Pool start's own guard ends while its first read is out.
    poolCurrent = false;
    poolRead.resolve(
      await listOf({
        state: "suspended",
        priceMcPerHour: { awakeMc: 150, suspendedMc: 4, stoppedMc: 2 },
      })(),
    );
    await settleWake();

    expect(await first).toEqual(TERMS_CHANGED);
    expect(await second).toEqual(TERMS_CHANGED);
    expect(await pool).toBeNull();
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls).toEqual([
      ["Couldn't wake this sandbox", { description: "Try again in a moment." }],
    ]);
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

describe("wakeSandboxOnPick a thawed pick", () => {
  it("sends the verb for a sandbox the list says is thawed while the registry and directory still say frozen", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const baseEntry = sandboxHostEntry(HOST_ID, null);
    const entry = {
      ...baseEntry,
      sandbox: {
        state: "suspended" as const,
        frozen: true,
        profile: "agent" as const,
        ownerTeamName: null,
        ownerTeamId: null,
      },
    };
    seedRegisteredHosts(
      binding,
      sandboxHostListItemFixture(HOST_ID, "suspended", true),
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

  it("sends no second request for a retry made after the wake timed out but before its request settled", async () => {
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

describe("startSandboxWake joins only a wake that can still answer for it", () => {
  const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
  const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
  const SINCE = 1_791_000_010_000;
  const resting = sandboxSummaryFixture({
    id: "sbx_1",
    hostId: HOST_ID,
    state: "stopped",
    capacityWaitSupported: true,
  });
  const queued = (operationId: string, step: number): SandboxSummary => ({
    ...resting,
    state: "starting",
    lastTransitionAt: resting.lastTransitionAt + step,
    wakeOperationId: operationId,
    capacityWait: { operationId, since: SINCE },
  });
  const awakeB: SandboxSummary = {
    ...resting,
    state: "awake",
    lastTransitionAt: resting.lastTransitionAt + 3,
    wakeOperationId: OPERATION_B,
  };

  /** Each read answers the next row; the last one repeats. */
  function scriptRows(
    binding: FakeSandboxBinding,
    rows: readonly SandboxSummary[],
  ): void {
    let read = 0;
    binding.auth.listSandboxes.mockImplementation(() => {
      const row = rows[Math.min(read, rows.length - 1)];
      read += 1;
      return Promise.resolve({ kind: "ok", response: { sandboxes: [row] } });
    });
  }

  function liveBinding() {
    const live = getHostBindingSnapshot();
    if (live === null) throw new Error("Expected a host binding");
    return live;
  }

  it.each([
    "same",
    "elsewhere",
    "burst",
    "silent",
    "disconnected",
    "joined send",
  ])(
    "uses the host's recovery ring during a Send wake (%s)",
    async (source) => {
      signInForWakeTerms();
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const waking: SandboxSummary = {
        ...resting,
        state: "resuming",
        wakeOperationId: OPERATION_B,
      };
      scriptRows(binding, [waking, awakeB]);
      vi.spyOn(remote, "hasReadyRemoteSession").mockImplementation(
        (id) => source !== "disconnected" && id === HOST_ID,
      );
      const start = Date.now();
      const times: number[] = [];
      binding.auth.getSandbox.mockImplementation((id) => {
        expect(id).toBe(resting.id);
        times.push(Date.now() - start);
        return Promise.resolve({
          kind: "ok",
          sandbox: { ...awakeB, guestConfigured: true, phase: "ready" },
        });
      });
      const first = startSandboxWake(
        queryClient,
        liveBinding(),
        HOST_ID,
        source === "joined send" ? null : "send",
      );
      const joined =
        source === "joined send"
          ? startSandboxWake(queryClient, liveBinding(), HOST_ID, "send")
          : null;
      await vi.advanceTimersByTimeAsync(100);
      const ring = () =>
        ringCloudRecoveryHolds(
          queryClient,
          source === "elsewhere" ? "other" : HOST_ID,
        );
      if (source !== "silent") ring();
      if (source === "burst") {
        ring();
        ring();
      }
      await vi.advanceTimersByTimeAsync(1899);
      const heard =
        source === "same" || source === "burst" || source === "joined send";
      expect(times).toEqual(heard ? [100] : []);
      expect(binding.auth.listSandboxes).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(await first).toEqual({ kind: "awake" });
      if (joined) expect(await joined).toEqual({ kind: "awake" });
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(heard ? 1 : 2);
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      expect(ringHoldsFor(queryClient).getSnapshot()).toEqual([]);
      ring();
      expect(times).toEqual(heard ? [100] : []);
    },
  );

  it.each(["failed", "unsupported"])(
    "keeps the timed read when the ring's single is %s",
    async (reason) => {
      signInForWakeTerms();
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const waking: SandboxSummary = {
        ...resting,
        state: "starting",
        wakeOperationId: OPERATION_B,
      };
      scriptRows(binding, [waking, awakeB]);
      vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
      if (reason === "unsupported")
        Object.defineProperty(binding.auth, "getSandbox", {
          value: undefined,
          configurable: true,
        });
      else binding.auth.getSandbox.mockRejectedValue(new Error("offline"));
      const wake = startSandboxWake(
        queryClient,
        liveBinding(),
        HOST_ID,
        "send",
      );
      await vi.advanceTimersByTimeAsync(100);
      ringCloudRecoveryHolds(queryClient, HOST_ID);
      await vi.advanceTimersByTimeAsync(1899);
      if (reason === "failed")
        expect(binding.auth.getSandbox).toHaveBeenCalledOnce();
      expect(binding.auth.listSandboxes).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(await wake).toEqual({ kind: "awake" });
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["another host", "newer list", "joined other host"])(
    "ignores the ring answer for %s",
    async (source) => {
      signInForWakeTerms();
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const waking: SandboxSummary = {
        ...resting,
        state: "resuming",
        wakeOperationId: OPERATION_B,
      };
      scriptRows(binding, [
        waking,
        { ...awakeB, wakeOperationId: OPERATION_A },
      ]);
      vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
      const pending = deferred<void>();
      binding.auth.getSandbox.mockImplementation(async () => {
        await pending.promise;
        return {
          kind: "ok",
          sandbox: {
            ...awakeB,
            hostId: source !== "newer list" ? "another" : HOST_ID,
            phase: "ready",
            guestConfigured: true,
          },
        };
      });
      const wake = startSandboxWake(
        queryClient,
        liveBinding(),
        HOST_ID,
        "send",
      );
      await vi.advanceTimersByTimeAsync(100);
      ringCloudRecoveryHolds(queryClient, HOST_ID);
      const joined =
        source === "joined other host"
          ? queryClient.fetchQuery(
              sandboxRowQueryOptions(
                liveBinding().auth,
                WAKE_TERMS_VIEWER,
                resting.id,
                true,
              ),
            )
          : null;
      await vi.advanceTimersByTimeAsync(100);
      expect(binding.auth.getSandbox).toHaveBeenCalledOnce();
      if (source === "newer list") {
        await queryClient.fetchQuery({
          ...sandboxListQueryOptions(
            liveBinding().auth,
            WAKE_TERMS_VIEWER,
            true,
          ),
          staleTime: 0,
        });
      }
      pending.resolve();
      await vi.advanceTimersByTimeAsync(1800);
      expect(await wake).toEqual({
        kind: "failed",
        detail: "another operation replaced the sandbox wake",
      });
      const key = sandboxRowQueryOptions(
        liveBinding().auth,
        WAKE_TERMS_VIEWER,
        resting.id,
        true,
      ).queryKey;
      if (joined) expect((await joined)?.row?.hostId).toBe("another");
      else expect(queryClient.getQueryData(key)).toBeUndefined();
    },
  );

  it("leaves an unconfirmed operation to the wake list", async () => {
    signInForWakeTerms();
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const waking: SandboxSummary = { ...resting, state: "resuming" };
    scriptRows(binding, [waking, awakeB]);
    vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
    binding.auth.getSandbox.mockResolvedValue({
      kind: "ok",
      sandbox: { ...awakeB, guestConfigured: true, phase: "ready" },
    });
    const wake = startSandboxWake(queryClient, liveBinding(), HOST_ID, "send");
    await vi.advanceTimersByTimeAsync(100);
    ringCloudRecoveryHolds(queryClient, HOST_ID);
    await vi.advanceTimersByTimeAsync(1900);
    expect(await wake).toEqual({ kind: "awake" });
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(binding.auth.getSandbox).not.toHaveBeenCalled();
  });

  it.each([1, 6])(
    "ordinary list read stays on time after %s not-yet-awake ring answers",
    async (rings) => {
      signInForWakeTerms();
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const waking: SandboxSummary = {
        ...resting,
        state: "resuming",
        wakeOperationId: OPERATION_B,
      };
      const start = Date.now();
      const lists: number[] = [];
      binding.auth.listSandboxes.mockImplementation(() => {
        const at = Date.now() - start;
        lists.push(at);
        const row = lists.length === 1 ? waking : awakeB;
        return Promise.resolve({ kind: "ok", response: { sandboxes: [row] } });
      });
      vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
      binding.auth.getSandbox.mockImplementation(() =>
        Promise.resolve({ kind: "ok", sandbox: waking }),
      );
      let done: number | null = null;
      const wake = startSandboxWake(
        queryClient,
        liveBinding(),
        HOST_ID,
        "send",
      );
      void wake.then(() => {
        done = Date.now() - start;
      });
      await vi.advanceTimersByTimeAsync(1900);
      for (let n = 0; n < rings; n += 1) {
        ringCloudRecoveryHolds(queryClient, HOST_ID);
        await vi.advanceTimersByTimeAsync(n === rings - 1 ? 1 : 1900);
      }
      await vi.advanceTimersByTimeAsync(20000);
      await wake;
      expect(lists).toEqual([0, 2000]);
      expect(done).toBe(2000);
    },
  );

  it("a wake ended by a ring answer leaves the list cache awake", async () => {
    signInForWakeTerms();
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const waking: SandboxSummary = {
      ...resting,
      state: "resuming",
      wakeOperationId: OPERATION_B,
    };
    scriptRows(binding, [waking, awakeB]);
    vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
    binding.auth.getSandbox.mockImplementation(() =>
      Promise.resolve({
        kind: "ok",
        sandbox: { ...awakeB, phase: "ready", guestConfigured: true },
      }),
    );
    await queryClient.prefetchQuery(
      sandboxListQueryOptions(liveBinding().auth, WAKE_TERMS_VIEWER, true),
    );
    binding.auth.listSandboxes.mockClear();
    scriptRows(binding, [waking, awakeB]);
    const wake = startSandboxWake(queryClient, liveBinding(), HOST_ID, "send");
    await vi.advanceTimersByTimeAsync(100);
    ringCloudRecoveryHolds(queryClient, HOST_ID);
    await vi.advanceTimersByTimeAsync(10);
    expect(await wake).toEqual({ kind: "awake" });
    const key = sandboxListQueryOptions(
      liveBinding().auth,
      WAKE_TERMS_VIEWER,
      true,
    ).queryKey;
    expect
      .soft(queryClient.getQueryData(key)?.sandboxes[0]?.state)
      .toBe("awake");
    await vi.advanceTimersByTimeAsync(30000);
    const cached = queryClient.getQueryData(
      sandboxListQueryOptions(liveBinding().auth, WAKE_TERMS_VIEWER, true)
        .queryKey,
    );
    expect(cached?.sandboxes[0]?.state).toBe("awake");
  });

  it("a ring answer carrying a failure does not end the wake early", async () => {
    signInForWakeTerms();
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const waking: SandboxSummary = {
      ...resting,
      state: "resuming",
      wakeOperationId: OPERATION_B,
    };
    scriptRows(binding, [waking, waking]);
    vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
    binding.auth.getSandbox.mockImplementation(() =>
      Promise.resolve({
        kind: "ok",
        sandbox: {
          ...waking,
          state: "failed",
          lastTransitionAt: waking.lastTransitionAt + 1,
        },
      }),
    );
    let done: unknown = null;
    const wake = startSandboxWake(queryClient, liveBinding(), HOST_ID, "send");
    void wake.then((outcome) => {
      done = outcome;
    });
    await vi.advanceTimersByTimeAsync(100);
    ringCloudRecoveryHolds(queryClient, HOST_ID);
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toBeNull();
    scriptRows(binding, [awakeB]);
    await vi.advanceTimersByTimeAsync(1890);
    expect(await wake).toEqual({ kind: "awake" });
  });

  // Captured on main 7ed9d566de with the same clock and transport script.
  it("preserves the ordinary wake trace through an unread list and retry", async () => {
    signInForWakeTerms();
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const waking: SandboxSummary = {
      ...resting,
      state: "resuming",
      wakeOperationId: OPERATION_B,
    };
    const start = Date.now();
    const trace: string[] = [];
    binding.auth.listSandboxes.mockImplementation(() => {
      const at = Date.now() - start;
      trace.push("list " + at);
      if (at === 2000)
        return Promise.resolve({ kind: "network-error", detail: "offline" });
      return Promise.resolve({
        kind: "ok",
        response: { sandboxes: [at < 6000 ? waking : awakeB] },
      });
    });
    vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
    binding.auth.getSandbox.mockResolvedValue({ kind: "ok", sandbox: waking });
    const wake = startSandboxWake(queryClient, liveBinding(), HOST_ID, "send");
    void wake.then((result) =>
      trace.push((result?.kind ?? "no result") + " " + (Date.now() - start)),
    );
    for (const tick of [1900, 2000, 2000]) {
      await vi.advanceTimersByTimeAsync(tick);
      ringCloudRecoveryHolds(queryClient, HOST_ID);
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(trace).toMatchInlineSnapshot(`
      [
        "list 0",
        "list 2000",
        "list 4000",
        "list 6000",
        "awake 6000",
      ]
    `);
  });

  it("leaves an in-flight single alone and observes a replacement only at the ordinary poll", async () => {
    signInForWakeTerms();
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const waking: SandboxSummary = {
      ...resting,
      state: "resuming",
      wakeOperationId: OPERATION_A,
    };
    scriptRows(binding, [waking, awakeB]);
    vi.spyOn(remote, "hasReadyRemoteSession").mockReturnValue(true);
    const held = deferred<void>();
    binding.auth.getSandbox
      .mockImplementationOnce(async () => {
        await held.promise;
        return { kind: "ok", sandbox: waking };
      })
      .mockResolvedValue({ kind: "ok", sandbox: awakeB });
    const wake = startSandboxWake(queryClient, liveBinding(), HOST_ID, "send");
    await vi.advanceTimersByTimeAsync(100);
    const earlier = queryClient.fetchQuery(
      sandboxRowQueryOptions(
        liveBinding().auth,
        WAKE_TERMS_VIEWER,
        resting.id,
        true,
      ),
    );
    ringCloudRecoveryHolds(queryClient, HOST_ID);
    await vi.advanceTimersByTimeAsync(100);
    expect(binding.auth.getSandbox).toHaveBeenCalledOnce();
    held.resolve();
    await earlier;
    await vi.advanceTimersByTimeAsync(1800);
    expect(binding.auth.getSandbox).toHaveBeenCalledOnce();
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(await wake).toEqual({
      kind: "failed",
      detail: "another operation replaced the sandbox wake",
    });
  });

  it("observes the wake now listed when Retry follows a wake that ended replaced while its request is held", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const held = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(held.promise);
    onTestFinished(() => {
      held.resolve({ kind: "ok", settled: false, state: "starting" });
    });
    scriptRows(binding, [
      resting,
      queued(OPERATION_A, 1),
      queued(OPERATION_B, 2),
    ]);

    const first = startSandboxWake(queryClient, liveBinding(), HOST_ID, "send");
    await settleWake();
    await settleWake();
    expect(await first).toEqual({
      kind: "failed",
      detail: "another operation replaced the sandbox wake",
    });

    scriptRows(binding, [queued(OPERATION_B, 2), awakeB]);
    const retry = startSandboxWake(queryClient, liveBinding(), HOST_ID, "send");
    await settleWake();

    expect(await retry).toEqual({ kind: "awake" });
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("sends a person's own capacity-wait request while an automatic tile open's request for the row is held", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const held = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(held.promise);
    onTestFinished(() => {
      held.resolve({ kind: "ok", settled: false, state: "starting" });
    });
    scriptRows(binding, [resting]);
    const live = liveBinding();

    const automatic = startSandboxWake(
      queryClient,
      { auth: live.auth, directory: live.directory, automaticTileOpen: true },
      HOST_ID,
      "open-terminal",
    );
    await vi.advanceTimersByTimeAsync(0);
    const send = startSandboxWake(queryClient, live, HOST_ID, "send");
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.auth.runSandboxVerb.mock.calls).toEqual([
      ["sbx_1", "start", "open-terminal", WAKE_BUDGET_MS],
      [
        "sbx_1",
        "start",
        { gesture: "send", waitForCapacity: true },
        WAKE_BUDGET_MS,
      ],
    ]);
    scriptRows(binding, [awakeB]);
    held.resolve({ kind: "ok", settled: false, state: "starting" });
    await settleWake();
    expect(await automatic).toEqual({ kind: "awake" });
    expect(await send).toEqual({ kind: "awake" });
  });

  it("reports a wake that ended in an error once, though a Send joined it", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const firstRead = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(firstRead.promise);
    const live = liveBinding();

    const first = startSandboxWake(queryClient, live, HOST_ID, "send");
    await vi.advanceTimersByTimeAsync(0);
    const joined = startSandboxWake(queryClient, live, HOST_ID, "send");
    await vi.advanceTimersByTimeAsync(0);
    firstRead.reject(new Error("the list read failed"));
    await settleWake();

    expect(await first).toBeNull();
    expect(await joined).toBeNull();
    expect(mocks.toastError.mock.calls).toEqual([
      ["Couldn't wake this sandbox", { description: "Try again in a moment." }],
    ]);
  });

  describe("a person's wake that took a tab open's place", () => {
    // The tab's wake did not ask to wait, so its row offers no queue.
    const listedStarting = sandboxSummaryFixture({
      id: "sbx_1",
      hostId: HOST_ID,
      state: "starting",
      lastTransitionAt: resting.lastTransitionAt + 1,
      wakeOperationId: OPERATION_A,
    });

    /** The tab open's wake, then a Send while the list shows it starting. */
    async function sendBesideTileOpen(
      binding: FakeSandboxBinding,
      listed: { row: SandboxSummary },
    ): Promise<void> {
      binding.auth.supportsCapacityWait.mockReturnValue(true);
      binding.auth.listSandboxes.mockImplementation(() =>
        Promise.resolve({ kind: "ok", response: { sandboxes: [listed.row] } }),
      );
      const live = liveBinding();
      void startSandboxWake(
        queryClient,
        { auth: live.auth, directory: live.directory, automaticTileOpen: true },
        HOST_ID,
        "open-terminal",
      );
      await vi.advanceTimersByTimeAsync(0);
      listed.row = listedStarting;
      void startSandboxWake(queryClient, live, HOST_ID, "send");
      await vi.advanceTimersByTimeAsync(0);
    }

    it("reports a wake that found no room once", async () => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const held = deferred<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockReturnValue(held.promise);
      const listed = { row: resting };
      await sendBesideTileOpen(binding, listed);

      listed.row = {
        ...resting,
        lastTransitionAt: resting.lastTransitionAt + 2,
        wakeOperationId: OPERATION_A,
        failureCode: "start:firecracker-node-slot-unavailable",
      };
      held.resolve({ kind: "ok", settled: true, state: "stopped" });
      await settleWake();
      await settleWake();

      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(mocks.toastError.mock.calls).toEqual([
        ["No room to start this sandbox right now. Its files are safe."],
      ]);
    });

    it("reports a wake that timed out once", async () => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      hangVerbUntilItsTimeout(binding, 0);
      await sendBesideTileOpen(binding, { row: resting });

      await vi.advanceTimersByTimeAsync(WAKE_BUDGET_MS + 5_000);
      await settleWake();

      expect(mocks.toastError.mock.calls).toEqual([
        [
          "Couldn't wake this sandbox",
          { description: "Try again in a moment." },
        ],
      ]);
    });
  });

  it("sends a tab open's request once while it is unanswered, though a person's request came between", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const held = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(refusal(402, "insufficient_credit"))
      .mockReturnValue(held.promise);
    scriptRows(binding, [resting]);
    const live = liveBinding();
    const tab = {
      auth: live.auth,
      directory: live.directory,
      automaticTileOpen: true as const,
    };

    const firstTab = startSandboxWake(
      queryClient,
      tab,
      HOST_ID,
      "open-terminal",
    );
    await vi.advanceTimersByTimeAsync(0);
    await startSandboxWake(queryClient, live, HOST_ID, "send");
    const secondTab = startSandboxWake(
      queryClient,
      tab,
      HOST_ID,
      "open-terminal",
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.auth.runSandboxVerb.mock.calls).toEqual([
      ["sbx_1", "start", "open-terminal", WAKE_BUDGET_MS],
      [
        "sbx_1",
        "start",
        { gesture: "send", waitForCapacity: true },
        WAKE_BUDGET_MS,
      ],
    ]);
    // The held request answers and the sandbox is up: both tab opens end
    // here, leaving no wake for the next test to join.
    scriptRows(binding, [awakeB]);
    held.resolve({ kind: "ok", settled: false, state: "starting" });
    await settleWake();
    expect(await firstTab).toEqual({ kind: "awake" });
    expect(await secondTab).toEqual({ kind: "awake" });
  });
});

// A wake can outlive a sign-out and a sign-in as someone else. It then stops
// reading the list under the new account's bearer, and reports and refreshes
// nothing: its outcome belongs to the account that started it.
describe("wakeSandboxOnPick across accounts", () => {
  const REGISTERED_HOSTS_KEY = ["auth", "registered-hosts"];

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
      false,
      "No room to start this sandbox right now. Its files are safe.",
    ],
    [
      "stopped",
      "start:firecracker-node-slot-unavailable",
      true,
      "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
    ],
    [
      "stopped",
      "start:firecracker-node-unanswered",
      false,
      "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
    ],
    ["stopped", "start:provider-capacity", false, null],
    [
      "suspended",
      "resume:firecracker-node-slot-unavailable",
      false,
      "No room to start this sandbox right now. Its files are safe.",
    ],
    [
      "suspended",
      "resume:firecracker-node-slot-unavailable",
      true,
      "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
    ],
    [
      "suspended",
      "resume:firecracker-node-unanswered",
      false,
      "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
    ],
    [
      "stopped",
      "start:firecracker-node-template-mismatch",
      false,
      "The sandbox image failed verification. The sandbox was stopped.",
    ],
    [
      "suspended",
      "resume:firecracker-node-template-mismatch",
      false,
      "The sandbox image failed verification. It couldn't start.",
    ],
  ] as const)(
    "reports a typed refusal when picking a %s sandbox for %s (saving: %s)",
    async (state, failureCode, filesStillSaving, message) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      binding.auth.listSandboxes.mockImplementation(listOf({ state }));
      binding.auth.runSandboxVerb.mockResolvedValue({
        ...refusal(502, "provider_failed"),
        failureCode,
        ...(filesStillSaving ? { filesStillSaving: true as const } : {}),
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

describe("a wake answered awake", () => {
  const SECOND_HOST_ID = "host-sbx-2";

  // A catch-up left under way would run on into the next test.
  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS);
    vi.restoreAllMocks();
  });

  function row(
    id: string,
    hostId: string,
    state: HostSandboxState,
  ): SandboxSummary {
    return sandboxSummaryFixture({ id, hostId, state });
  }

  function answeredRow(id: string, hostId: string): SandboxSummary {
    const asleep = row(id, hostId, "suspended");
    return {
      ...asleep,
      state: "awake",
      wakeOperationId: "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11",
      lastTransitionAt: asleep.lastTransitionAt + 1,
    };
  }

  function directoryEntry(
    hostId: string,
    state: HostSandboxState,
    websocketUrl: string | null,
  ): RemoteHostDirectoryEntry {
    const entry = sandboxHostEntry(hostId, null);
    if (entry.sandbox === null) throw new Error("Expected sandbox facts");
    return { ...entry, websocketUrl, sandbox: { ...entry.sandbox, state } };
  }

  const resuming = (hostId: string): RemoteHostDirectoryEntry =>
    directoryEntry(hostId, "resuming", "wss://relay.invalid/attach");

  function listKey(binding: FakeSandboxBinding, userId: string | null) {
    return sandboxQueryKeys.list(binding.auth, userId);
  }

  function listedRows(
    binding: FakeSandboxBinding,
    userId: string | null,
  ): readonly SandboxSummary[] | undefined {
    return queryClient.getQueryData<{ sandboxes: SandboxSummary[] }>(
      listKey(binding, userId),
    )?.sandboxes;
  }

  /** Every listed sandbox reads suspended, and its wake answers it awake. */
  function answeringBinding(userId: string | null): FakeSandboxBinding {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const rows = [
      row("sbx_1", HOST_ID, "suspended"),
      row("sbx_2", SECOND_HOST_ID, "suspended"),
    ];
    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: rows } }),
    );
    binding.auth.runSandboxVerb.mockImplementation((sandboxId) =>
      Promise.resolve({
        kind: "ok",
        settled: true,
        state: "awake",
        sandbox: answeredRow(
          sandboxId,
          sandboxId === "sbx_1" ? HOST_ID : SECOND_HOST_ID,
        ),
      }),
    );
    queryClient.setQueryData(listKey(binding, userId), { sandboxes: rows });
    return binding;
  }

  function wake(hostId: string) {
    return startSandboxWake(
      queryClient,
      getHostBindingSnapshot(),
      hostId,
      "send",
    );
  }

  function hostListInvalidations() {
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    return () =>
      spy.mock.calls.filter(
        ([filters]) =>
          JSON.stringify(filters?.queryKey) ===
          JSON.stringify(authQueryKeys.registeredHostsAll()),
      ).length;
  }

  it("ends on the answered row with no further list read, listing it before the outcome is handed on", async () => {
    const binding = answeringBinding(null);
    let listedAtOutcome: readonly SandboxSummary[] | undefined;

    const outcome = wake(HOST_ID).then((result) => {
      listedAtOutcome = listedRows(binding, null);
      return result;
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(await outcome).toEqual({ kind: "awake" });
    expect(listedAtOutcome).toContainEqual(answeredRow("sbx_1", HOST_ID));
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
  });

  it("stores and reports nothing when the account changes while the answer is under way", async () => {
    signInForWakeTerms();
    const binding = answeringBinding(WAKE_TERMS_VIEWER);
    const answer = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(answer.promise);
    const invalidations = hostListInvalidations();

    const outcome = wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(0);
    signInAs("user-b");
    answer.resolve({
      kind: "ok",
      settled: true,
      state: "awake",
      sandbox: answeredRow("sbx_1", HOST_ID),
    });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await outcome).toBeNull();
    expect(listedRows(binding, WAKE_TERMS_VIEWER)).toContainEqual(
      row("sbx_1", HOST_ID, "suspended"),
    );
    expect(binding.directory.refresh).not.toHaveBeenCalled();
    expect(invalidations()).toBe(0);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it("reads both host lists again until the directory has the sandbox awake and reachable", async () => {
    const binding = answeringBinding(null);
    let entry = resuming(HOST_ID);
    binding.directory.findById.mockImplementation(() => entry);
    const invalidations = hostListInvalidations();

    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(500);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(2);
    expect(invalidations()).toBe(2);
    expect(catchUps(HOST_ID)).toBe(1);

    entry = directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach");
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.directory.refresh).toHaveBeenCalledTimes(2);
    expect(invalidations()).toBe(2);
    expect(catchUps(HOST_ID)).toBe(0);
  });

  it("goes on reading while the directory has the sandbox awake but with no address", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockReturnValue(
      directoryEntry(HOST_ID, "awake", null),
    );

    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(1_500);

    expect(binding.directory.refresh).toHaveBeenCalledTimes(3);
  });

  it("reads the directory every 2 s from 7.5 s on, and gives up after 2 minutes with one read of the registered hosts", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockReturnValue(resuming(HOST_ID));
    const invalidations = hostListInvalidations();

    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(7_500);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 2);

    await vi.advanceTimersByTimeAsync(LAST_PACED_READ_MS - 9_500);
    expect(catchUps(HOST_ID)).toBe(1);
    expect(invalidations()).toBe(QUICK_READS);
    await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS - LAST_PACED_READ_MS);
    expect(catchUps(HOST_ID)).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(binding.directory.refresh).toHaveBeenCalledTimes(
      QUICK_READS + PACED_READS,
    );
    expect(invalidations()).toBe(QUICK_READS + 1);
  });

  it.each([
    {
      why: "the directory has it reachable",
      end: (binding: FakeSandboxBinding) =>
        binding.directory.findById.mockReturnValue(
          directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach"),
        ),
    },
    {
      why: "its own row is no longer awake",
      end: (binding: FakeSandboxBinding) =>
        queryClient.setQueryData(listKey(binding, null), {
          sandboxes: [row("sbx_1", HOST_ID, "suspending")],
        }),
    },
    {
      why: "the directory lists it suspended",
      end: (binding: FakeSandboxBinding) =>
        binding.directory.findById.mockReturnValue(
          directoryEntry(HOST_ID, "suspended", null),
        ),
    },
    {
      why: "the directory lists it stopped",
      end: (binding: FakeSandboxBinding) =>
        binding.directory.findById.mockReturnValue(
          directoryEntry(HOST_ID, "stopped", null),
        ),
    },
  ])(
    "ends the 2 s reads with one read of the registered hosts once $why",
    async ({ end }) => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockReturnValue(resuming(HOST_ID));
      const invalidations = hostListInvalidations();

      await wake(HOST_ID);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(catchUps(HOST_ID)).toBe(1);
      expect(invalidations()).toBe(QUICK_READS);
      end(binding);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(catchUps(HOST_ID)).toBe(0);
      expect(invalidations()).toBe(QUICK_READS + 1);
      await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS);
      expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 2);
      expect(invalidations()).toBe(QUICK_READS + 1);
    },
  );

  it("still reads the registered hosts at its end when others took every directory read of the 2 s pace", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockReturnValue(resuming(HOST_ID));
    const invalidations = hostListInvalidations();
    const takeRead = (): boolean => {
      const directory = getHostBindingSnapshot()?.directory;
      if (directory === undefined) throw new Error("Expected a directory");
      return refreshDirectoryPaced(directory, Date.now());
    };

    await wake(HOST_ID);
    // Just before the reads at 7.5 s and 9.5 s.
    await vi.advanceTimersByTimeAsync(7_400);
    expect(takeRead()).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(takeRead()).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 2);
    binding.directory.findById.mockReturnValue(
      directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach"),
    );
    await vi.advanceTimersByTimeAsync(2_000);

    expect(catchUps(HOST_ID)).toBe(0);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 2);
    expect(invalidations()).toBe(QUICK_READS + 1);
  });

  it("goes on past its quick reads while the directory still lists the sandbox suspended from before the wake, until it is reachable", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockReturnValue(
      directoryEntry(HOST_ID, "suspended", null),
    );
    const invalidations = hostListInvalidations();

    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(7_499);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS);
    await vi.advanceTimersByTimeAsync(1);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 2);
    expect(catchUps(HOST_ID)).toBe(1);
    expect(invalidations()).toBe(QUICK_READS);

    binding.directory.findById.mockReturnValue(
      directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach"),
    );
    await vi.advanceTimersByTimeAsync(2_000);

    expect(catchUps(HOST_ID)).toBe(0);
    await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(QUICK_READS + 2);
    expect(invalidations()).toBe(QUICK_READS + 1);
  });

  it("lets a read of the sandbox list that is under way during the 2 s reads finish, and its answer is stored", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockReturnValue(resuming(HOST_ID));
    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(8_000);
    const late = deferred<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockClear();
    binding.auth.listSandboxes.mockReturnValueOnce(late.promise);
    // Only a list on screen is read again when it is invalidated.
    const onScreen = new QueryObserver(queryClient, {
      ...sandboxListQueryOptions(binding.auth, null, true),
      staleTime: 0,
    });
    onTestFinished(onScreen.subscribe(() => undefined));
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_500);
    const sandboxes = [
      answeredRow("sbx_1", HOST_ID),
      row("sbx_3", "host-sbx-3", "awake"),
    ];
    late.resolve({ kind: "ok", response: { sandboxes } });
    await vi.advanceTimersByTimeAsync(0);

    expect(catchUps(HOST_ID)).toBe(1);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expect(listedRows(binding, null)).toEqual(sandboxes);
  });

  it("leaves only the newer catch-up going after two wakes of one computer", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockReturnValue(resuming(HOST_ID));

    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(200);
    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS);

    // One read from the first wake, then the second's whole catch-up.
    expect(binding.directory.refresh).toHaveBeenCalledTimes(
      1 + QUICK_READS + PACED_READS,
    );
    expect(catchUps(HOST_ID)).toBe(0);
  });

  it("has two woken computers share the 2 s pace after their quick reads", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockImplementation(resuming);

    await wake(HOST_ID);
    // Half a pace out of step.
    await vi.advanceTimersByTimeAsync(1_000);
    await wake(SECOND_HOST_ID);
    await vi.advanceTimersByTimeAsync(9_000);
    const before = binding.directory.refresh.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.directory.refresh).toHaveBeenCalledTimes(before + 10);
    await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(
      2 * QUICK_READS + PACED_READS,
    );
    expect(catchUps(HOST_ID)).toBe(0);
    expect(catchUps(SECOND_HOST_ID)).toBe(0);
  });

  /** A change made among the quick reads, and one made at the 2 s pace. */
  const changes = [
    { when: "0.5 s", at: 500, reads: 2 },
    { when: "10 s", at: 10_000, reads: QUICK_READS + 2 },
  ];

  it.each(changes)(
    "stops reading the host lists once the account changes at $when",
    async ({ at, reads }) => {
      signInForWakeTerms();
      const binding = answeringBinding(WAKE_TERMS_VIEWER);
      binding.directory.findById.mockReturnValue(resuming(HOST_ID));

      await wake(HOST_ID);
      await vi.advanceTimersByTimeAsync(at);
      signInAs("user-b");
      await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS);

      expect(binding.directory.refresh).toHaveBeenCalledTimes(reads);
      expect(catchUps(HOST_ID)).toBe(0);
    },
  );

  it.each(changes)(
    "stops reading the host lists once the sandbox's own row is no longer awake at $when",
    async ({ at, reads }) => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockReturnValue(resuming(HOST_ID));

      await wake(HOST_ID);
      await vi.advanceTimersByTimeAsync(at);
      queryClient.setQueryData(listKey(binding, null), {
        sandboxes: [row("sbx_1", HOST_ID, "suspending")],
      });
      await vi.advanceTimersByTimeAsync(PAST_CATCH_UP_MS);

      expect(binding.directory.refresh).toHaveBeenCalledTimes(reads);
      expect(catchUps(HOST_ID)).toBe(0);
    },
  );

  it("reads the host lists once after a wake that does not end awake", async () => {
    const binding = answeringBinding(null);
    binding.directory.findById.mockReturnValue(resuming(HOST_ID));
    binding.auth.runSandboxVerb.mockResolvedValue(
      refusal(402, "insufficient_credit"),
    );
    const invalidations = hostListInvalidations();

    await wake(HOST_ID);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(invalidations()).toBe(1);
    expect(catchUps(HOST_ID)).toBe(0);
  });

  describe("for a picker that then asks the host", () => {
    afterEach(() => {
      resetHostConnectionRegistryForTest();
    });

    /** Tells the host rows' subscribers that the directory changed. */
    function hostRows(): () => void {
      let changed: () => void = () => undefined;
      installHostConnectionRegistrySource({
        directory: {
          findById: () => null,
          onDirectoryChanged: (listener) => {
            changed = listener;
            return { dispose: () => undefined };
          },
        },
        leases: null,
      });
      return () => changed();
    }

    function reachPick(pick: HostScopeOption, signal: AbortSignal) {
      const settled: boolean[] = [];
      void wakeSandboxOnPickAndReach(pick, signal).then((reached) =>
        settled.push(reached),
      );
      return settled;
    }

    /** The offer matches what the wake reads: the same row and the same owner. */
    function reach(signal: AbortSignal) {
      return reachPick(
        sandboxOptionWithEntry("suspended", false, resuming(HOST_ID)),
        signal,
      );
    }

    /** One read of the sandbox list, through the query every view reads. */
    function readList(
      binding: FakeSandboxBinding,
      answer: Promise<SandboxListFetchResult>,
    ) {
      binding.auth.listSandboxes.mockReturnValueOnce(answer);
      return queryClient.fetchQuery({
        ...sandboxListQueryOptions(binding.auth, null, true),
        staleTime: 0,
      });
    }

    function listed(
      state: HostSandboxState,
      lastTransitionAt: number,
    ): SandboxListFetchResult {
      return {
        kind: "ok",
        response: {
          sandboxes: [{ ...row("sbx_1", HOST_ID, state), lastTransitionAt }],
        },
      };
    }

    /** Later than the row the wake is answered with. */
    const FAILED_AT = row("sbx_1", HOST_ID, "failed").lastTransitionAt + 10;

    it("answers true only once the lists show the woken host can be reached", async () => {
      const binding = answeringBinding(null);
      let entry = resuming(HOST_ID);
      binding.directory.findById.mockImplementation(() => entry);
      const rowsChanged = hostRows();

      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      rowsChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual([]);

      entry = directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach");
      rowsChanged();
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual([true]);
    });

    /** A change to either list must not reach a wait that has ended. */
    function rowReadsAfterEnd(
      binding: FakeSandboxBinding,
      rowsChanged: () => void,
    ): number {
      binding.directory.findById.mockClear();
      rowsChanged();
      queryClient.setQueryData(listKey(binding, null), {
        sandboxes: [row("sbx_1", HOST_ID, "awake")],
      });
      return binding.directory.findById.mock.calls.length;
    }

    const WAKE_FAILED = [
      ["Couldn't wake this sandbox", { description: "Try again in a moment." }],
    ];

    it("gives up, and says so once, on a woken host that stays out of reach for a whole wake", async () => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockImplementation(resuming);
      const rowsChanged = hostRows();

      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(WAKE_BUDGET_MS - 1);
      expect(settled).toEqual([]);
      expect(mocks.toastError).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(settled).toEqual([false]);
      expect(mocks.toastError.mock.calls).toEqual(WAKE_FAILED);
      expect(rowReadsAfterEnd(binding, rowsChanged)).toBe(0);
    });

    it.each([
      {
        list: "the sandbox list",
        state: "failed",
        end: async (binding: FakeSandboxBinding) => {
          await readList(binding, Promise.resolve(listed("failed", FAILED_AT)));
        },
      },
      {
        list: "the host list",
        state: "destroyed",
        end: (binding: FakeSandboxBinding, rowsChanged: () => void) => {
          binding.directory.findById.mockReturnValue(
            directoryEntry(HOST_ID, "destroyed", "wss://relay.invalid/attach"),
          );
          rowsChanged();
          return Promise.resolve();
        },
      },
    ])("answers false at once when $list reads $state", async ({ end }) => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockImplementation(resuming);
      const rowsChanged = hostRows();
      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual([]);

      await end(binding, rowsChanged);
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual([false]);
      expect(mocks.toastError.mock.calls).toEqual(WAKE_FAILED);
      expect(rowReadsAfterEnd(binding, rowsChanged)).toBe(0);
    });

    it("answers false when the host list still reads awake and the sandbox list says it failed", async () => {
      const binding = answeringBinding(null);
      let entry = resuming(HOST_ID);
      binding.directory.findById.mockImplementation(() => entry);
      hostRows();
      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);

      const late = deferred<SandboxListFetchResult>();
      const read = readList(binding, late.promise);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual([]);

      // Both lists answer at once: the end is judged first.
      entry = directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach");
      late.resolve(listed("failed", FAILED_AT));
      await read;
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual([false]);
      expect(mocks.toastError.mock.calls).toEqual(WAKE_FAILED);
    });

    it("waits on past a failed list read that was under way when the wake began", async () => {
      const binding = answeringBinding(null);
      queryClient.removeQueries({ queryKey: listKey(binding, null) });
      let entry = resuming(HOST_ID);
      binding.directory.findById.mockImplementation(() => entry);
      const rowsChanged = hostRows();
      const late = deferred<SandboxListFetchResult>();
      const underWay = readList(binding, late.promise);
      await vi.advanceTimersByTimeAsync(0);

      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      late.resolve(listed("failed", FAILED_AT));
      await underWay;
      await vi.advanceTimersByTimeAsync(0);
      expect(listedRows(binding, null)?.map((item) => item.state)).toEqual([
        "failed",
      ]);
      expect(settled).toEqual([]);

      entry = directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach");
      rowsChanged();
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual([true]);
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("answers false at once when a read sent during the wait repeats the failure listed before the wake", async () => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockImplementation(resuming);
      hostRows();
      await readList(binding, Promise.resolve(listed("failed", FAILED_AT)));

      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual([]);

      await readList(binding, Promise.resolve(listed("failed", FAILED_AT)));
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual([false]);
      expect(mocks.toastError.mock.calls).toEqual(WAKE_FAILED);
    });

    it("sends no wake for a resuming host the server says fell asleep again", async () => {
      const binding = answeringBinding(null);

      const settled = reachPick(
        sandboxOption("resuming", false),
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(10_000);

      expect(settled).toEqual([false]);
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      expect(mocks.toastError.mock.calls).toEqual(WAKE_FAILED);
    });

    it("joins a resuming host the server says is still on its way", async () => {
      const binding = answeringBinding(null);
      binding.auth.listSandboxes
        .mockResolvedValueOnce(listed("resuming", 1))
        .mockResolvedValue(listed("awake", 2));
      binding.directory.findById.mockReturnValue(
        directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach"),
      );
      hostRows();

      const settled = reachPick(
        sandboxOption("resuming", false),
        new AbortController().signal,
      );
      await settleWake();

      expect(settled).toEqual([true]);
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    });

    /** A host picked before the sandbox list answered: it has no row. */
    function pickWithoutRow(state: HostSandboxState): HostScopeOption {
      const pick = sandboxOptionWithEntry(state, false, resuming(HOST_ID));
      if (pick.sandbox === null) throw new Error("Expected sandbox facts");
      return { ...pick, sandbox: { ...pick.sandbox, summary: null } };
    }

    it.each(["resuming", "awake"] as const)(
      "reaches a host picked without its row that the server says is %s",
      async (state) => {
        const binding = answeringBinding(null);
        binding.auth.listSandboxes
          .mockResolvedValueOnce(listed(state, 1))
          .mockResolvedValue(listed("awake", 2));
        binding.directory.findById.mockReturnValue(
          directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach"),
        );
        hostRows();

        const settled = reachPick(
          pickWithoutRow("resuming"),
          new AbortController().signal,
        );
        await settleWake();

        expect(settled).toEqual([true]);
        expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      },
    );

    it("sends no wake for a sleeping host picked without its row, whose price nobody was shown", async () => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockImplementation(resuming);

      const settled = reachPick(
        pickWithoutRow("suspended"),
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(10_000);

      expect(settled).toEqual([false]);
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      expect(mocks.toastError.mock.calls).toEqual(WAKE_FAILED);
    });

    it("answers false, and says so once, with no host connection to wake through", async () => {
      mocks.binding = null;

      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual([false]);
      expect(mocks.toastError.mock.calls).toEqual(WAKE_FAILED);
    });

    it("waits on past a failure that the host list showed before this wake", async () => {
      const binding = answeringBinding(null);
      let entry = directoryEntry(HOST_ID, "failed", null);
      binding.directory.findById.mockImplementation(() => entry);
      const rowsChanged = hostRows();

      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      rowsChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual([]);

      entry = directoryEntry(HOST_ID, "awake", "wss://relay.invalid/attach");
      rowsChanged();
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toEqual([true]);
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("answers false for a host that did not wake", async () => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockImplementation(resuming);
      binding.auth.runSandboxVerb.mockResolvedValue(
        refusal(402, "insufficient_credit"),
      );

      const settled = reach(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(10_000);

      expect(settled).toEqual([false]);
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    });

    it("answers false when the wait is aborted, and stops reading the host's row", async () => {
      const binding = answeringBinding(null);
      binding.directory.findById.mockImplementation(resuming);
      const rowsChanged = hostRows();
      const wait = new AbortController();

      const settled = reach(wait.signal);
      await vi.advanceTimersByTimeAsync(0);
      wait.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toEqual([false]);

      binding.directory.findById.mockClear();
      rowsChanged();
      expect(binding.directory.findById).not.toHaveBeenCalled();
    });
  });
});

describe("a wake a button recorded", () => {
  const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
  const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
  const asleep = sandboxSummaryFixture({
    id: "sbx_1",
    hostId: HOST_ID,
    state: "suspended",
  });

  /** The row as it moves on: `step` orders it after the ones before. */
  function moved(
    state: HostSandboxState,
    operationId: string,
    step: number,
  ): SandboxSummary {
    return {
      ...asleep,
      state,
      wakeOperationId: operationId,
      lastTransitionAt: asleep.lastTransitionAt + step,
    };
  }

  const resuming = moved("resuming", OPERATION_A, 1);
  const awake = moved("awake", OPERATION_A, 2);

  // A follow left under way would run on into the next test.
  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(300_000);
  });

  /** A binding whose list answers `listed.row`. */
  function listing(row: SandboxSummary) {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const listed = { row };
    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [listed.row] } }),
    );
    return { binding, listed };
  }

  function liveBinding() {
    const live = getHostBindingSnapshot();
    if (live === null) throw new Error("Expected a host binding");
    return live;
  }

  function press(row: SandboxSummary): boolean {
    return followPressedWake({
      client: queryClient,
      binding: liveBinding(),
      row,
    });
  }

  function directoryEntry(state: HostSandboxState): RemoteHostDirectoryEntry {
    const entry = sandboxHostEntry(HOST_ID, null);
    if (entry.sandbox === null) throw new Error("Expected sandbox facts");
    return {
      ...entry,
      websocketUrl: "wss://relay.invalid/attach",
      sandbox: { ...entry.sandbox, state },
    };
  }

  function cachedRows(
    binding: FakeSandboxBinding,
    userId: string | null,
  ): readonly SandboxSummary[] | undefined {
    return queryClient.getQueryData<{ sandboxes: SandboxSummary[] }>(
      sandboxQueryKeys.list(binding.auth, userId),
    )?.sandboxes;
  }

  it.each(["resuming", "starting", "creating"] as const)(
    "reads the list every 2 s from a %s row until it says awake, then reads the computer lists again",
    async (state) => {
      const { binding, listed } = listing(moved(state, OPERATION_A, 1));

      press(listed.row);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_001);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
      expect(binding.directory.refresh).not.toHaveBeenCalled();
      expect(wakeMutations()).toBe(1);

      listed.row = awake;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(cachedRows(binding, null)).toEqual([awake]);
      expect(binding.directory.refresh).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(20_000);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
      expect(wakeMutations()).toBe(0);
    },
  );

  it("sends no request, and stops reading when the sandbox is at rest again", async () => {
    const { binding, listed } = listing(resuming);

    press(resuming);
    await vi.advanceTimersByTimeAsync(2_000);
    listed.row = moved("suspended", OPERATION_A, 2);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);
  });

  it("reads the computer lists at once from an awake row, until they have a computer that was not listed yet", async () => {
    const { binding } = listing(awake);
    // A first open makes the computer, and its first read can be slow.
    binding.directory.findById.mockReturnValue(null);

    expect(press(awake)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(2);
    binding.directory.findById.mockReturnValue(directoryEntry("starting"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(3);
    binding.directory.findById.mockReturnValue(directoryEntry("awake"));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.directory.refresh).toHaveBeenCalledTimes(3);
    expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    expect(wakeMutations()).toBe(0);
  });

  it("reads the computer lists every 2 s, for 2 minutes at most, when they never have the computer", async () => {
    const { binding } = listing(awake);
    binding.directory.findById.mockReturnValue(null);

    press(awake);
    await vi.advanceTimersByTimeAsync(LAST_PACED_READ_MS);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(
      QUICK_READS + PACED_READS,
    );
    expect(catchUps(HOST_ID)).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(binding.directory.refresh).toHaveBeenCalledTimes(
      QUICK_READS + PACED_READS,
    );
    expect(catchUps(HOST_ID)).toBe(0);
  });

  it.each(["awake", "starting"] as const)(
    "keeps following the newer wake when an older %s answer arrives late",
    async (state) => {
      const newer = moved("resuming", OPERATION_B, 3);
      const { binding, listed } = listing(newer);
      binding.directory.findById.mockReturnValue(directoryEntry("awake"));

      expect(press(newer)).toBe(false);
      expect(press(moved(state, OPERATION_A, 2))).toBe(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(binding.directory.refresh).not.toHaveBeenCalled();
      listed.row = moved("awake", OPERATION_B, 4);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
      expect(wakeMutations()).toBe(0);
    },
  );

  it("ends the follow and reads the computer lists at once when the same operation is answered awake", async () => {
    const { binding, listed } = listing(resuming);
    binding.directory.findById.mockReturnValue(directoryEntry("awake"));

    expect(press(resuming)).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(binding.directory.refresh).not.toHaveBeenCalled();
    listed.row = awake;
    expect(press(awake)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);
  });

  it("goes on with the first follow when the same operation is pressed again", async () => {
    const { binding } = listing(resuming);

    press(resuming);
    await vi.advanceTimersByTimeAsync(1_000);
    press(resuming);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(1);
  });

  it("follows only the newer press after Resume, Suspend and Resume, up to awake", async () => {
    const { binding, listed } = listing(resuming);
    const resumedAgain = moved("resuming", OPERATION_B, 3);

    press(resuming);
    await vi.advanceTimersByTimeAsync(3_000);
    listed.row = resumedAgain;
    press(resumedAgain);
    // The first follow would have read at 4 s; the newer one reads at 5 s.
    await vi.advanceTimersByTimeAsync(1_500);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(wakeMutations()).toBe(1);

    listed.row = moved("awake", OPERATION_B, 4);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(cachedRows(binding, null)).toEqual([listed.row]);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);
  });

  it.each([
    ["lands awake", awake],
    ["goes back to rest", moved("suspended", OPERATION_A, 2)],
    ["runs out of time", resuming],
  ])("says nothing when the followed wake %s", async (_outcome, last) => {
    const { binding, listed } = listing(resuming);

    press(resuming);
    listed.row = last;
    await vi.advanceTimersByTimeAsync(WAKE_BUDGET_MS + 1_000);
    const reads = binding.auth.listSandboxes.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads);
    expect(wakeMutations()).toBe(0);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it.each(["open-terminal", "send"] as const)(
    "reports a failed wake once, from the %s that came while the press was followed, with no second Resume",
    async (gesture) => {
      const { binding, listed } = listing(resuming);

      press(resuming);
      const joined = startSandboxWake(
        queryClient,
        liveBinding(),
        HOST_ID,
        gesture,
      );
      await vi.advanceTimersByTimeAsync(0);
      listed.row = moved("suspended", OPERATION_A, 2);
      await vi.advanceTimersByTimeAsync(20_000);

      expect((await joined)?.kind).toBe("failed");
      expect(mocks.toastError.mock.calls).toEqual([
        [
          "Couldn't wake this sandbox",
          { description: "Try again in a moment." },
        ],
      ]);
      expect(mocks.toastWarning).not.toHaveBeenCalled();
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    },
  );

  it("stops reading, and stores nothing more, once the account changes", async () => {
    signInForWakeTerms();
    const { binding, listed } = listing(resuming);

    press(resuming);
    await vi.advanceTimersByTimeAsync(2_000);
    signInAs("user-b");
    listed.row = awake;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expect(cachedRows(binding, WAKE_TERMS_VIEWER)).toEqual([resuming]);
    expect(cachedRows(binding, "user-b")).toBeUndefined();
    expect(binding.directory.refresh).not.toHaveBeenCalled();
    expect(wakeMutations()).toBe(0);
  });

  it.each([
    ["a suspended row", moved("suspended", OPERATION_A, 1)],
    ["a suspending row", moved("suspending", OPERATION_A, 1)],
    ["a stopped row", moved("stopped", OPERATION_A, 1)],
    ["a stopping row", moved("stopping", OPERATION_A, 1)],
    ["a failed row", moved("failed", OPERATION_A, 1)],
    ["a frozen row on its way", { ...resuming, frozen: true }],
    ["a frozen awake row", { ...awake, frozen: true }],
  ] as const)("follows nothing from %s", async (_row, row) => {
    const { binding } = listing(resuming);

    expect(press(row)).toBe(false);
    expect(wakeMutations()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
    expect(binding.directory.refresh).not.toHaveBeenCalled();
  });
});
