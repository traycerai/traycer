import { getHostBindingSnapshot } from "@/lib/host/runtime";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type {
  SandboxOperation,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxSummaryFixture,
  sandboxOperationFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { SandboxCreditSource } from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  type SandboxListFetchResult,
  type SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

const HOST_ID = "host-sbx-1";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  toastWarning: vi.fn<
    (
      message: string,
      options:
        | {
            action?: { label: string; onClick: () => void };
            description?: string;
          }
        | undefined,
    ) => void
  >(),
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
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  startSandboxWake,
  wakeSandboxOnPick,
} from "@/lib/sandboxes/sandbox-wake";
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

beforeEach(() => {
  vi.useFakeTimers();
  mocks.binding = createFakeSandboxBinding();
  mocks.toastWarning.mockClear();
  mocks.toastError.mockClear();
});
afterEach(() => {
  queryClient.clear();
  vi.useRealTimers();
});

describe("wakeSandboxOnPick", () => {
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
        SANDBOX_VERB_FETCH_TIMEOUT_MS,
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
        SANDBOX_VERB_FETCH_TIMEOUT_MS,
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
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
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
    binding.directory.findById.mockReturnValue(sandboxHostEntry(HOST_ID, null));
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 10_100,
    });

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      { description: "Add 11 credits, then try again." },
    );

    binding.auth.runSandboxVerb.mockResolvedValueOnce(
      refusal(402, "insufficient_credit"),
    );
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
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

      wakeSandboxOnPick(sandboxOption("suspended", false), null);
      await settleWake();

      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Not enough credits to wake this sandbox",
      );
    },
  );

  it("names the pot a team sandbox's refused wake was checked against, in the line a row shows", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.directory.findById.mockReturnValue(
      sandboxHostEntry(HOST_ID, { id: "team_1", name: "Acme" }),
    );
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
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      {
        description:
          "Your Acme allowance is short $0.12. $0.12 more wakes it for an hour.",
      },
    );

    refuseFrom("team");
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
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
    binding.directory.findById.mockReturnValue(
      sandboxHostEntry(HOST_ID, { id: "team_1", name: "Acme" }),
    );
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );

    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 10_100,
      creditSource: "personal",
    });
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    expect(mocks.toastWarning).toHaveBeenLastCalledWith(
      "Not enough credits to wake this sandbox",
      { description: "Add 11 credits, then try again." },
    );

    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 10_100,
    });
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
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

  it("offers another wake when the list could not be read before any verb was sent", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "network-error",
      detail: "lost",
    });
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await settleWake();
    expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls[0]?.[0]).toBe(
      "Couldn't wake this sandbox",
    );
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it.each(["unproved", "failed"] as const)(
    "reports %s evidence on the same Resume the open joined",
    async (result) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const operation = sandboxOperationFixture({
        state: "resuming",
        fromState: "suspended",
        evidence: null,
      });
      const evidence = { verb: "resume", result, cause: "network" } as const;
      binding.auth.listSandboxes
        .mockImplementationOnce(listOf({ state: "resuming", operation }))
        .mockImplementation(
          listOf({
            state: result === "failed" ? "stopped" : "resuming",
            operation: { ...operation, evidence },
            displayName: "build-box",
          }),
        );
      const client = new QueryClient();
      const wake = startSandboxWake(
        { client, signal: new AbortController().signal },
        getHostBindingSnapshot(),
        HOST_ID,
        "open-terminal",
      );
      await settleWake();
      await expect(wake).resolves.toMatchObject({
        kind: result === "failed" ? "operation-failed" : "unconfirmed",
        evidence,
      });
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      expect(client.isMutating()).toBe(0);
      if (result === "failed")
        expect(mocks.toastError).toHaveBeenCalledWith(
          "Couldn't resume build-box. The connection to it is down.",
        );
      else
        expect(mocks.toastWarning.mock.calls[0][1]?.description).toBe(
          "The connection to build-box is down. We can't confirm whether build-box resumed.",
        );
    },
  );

  /** The sender's first read is the earlier rest; a joiner's is the Resume
   * already under way. The Resume then lands at rest with no evidence. */
  function scriptLanding(
    binding: FakeSandboxBinding,
    caller: "sender" | "joiner",
    landing: Partial<SandboxOperation> & { readonly state: HostSandboxState },
    failureCode: string | null,
  ): void {
    const rest = sandboxOperationFixture({
      at: 1_000,
      fromState: "awake",
      state: "suspended",
      cause: "idle",
      outcomeCause: "idle",
    });
    const resume = sandboxOperationFixture({
      at: 2_000,
      fromState: "suspended",
      state: "resuming",
    });
    const first =
      caller === "sender"
        ? { state: "suspended" as const, operation: rest }
        : { state: "resuming" as const, operation: resume };
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "resuming",
    });
    binding.auth.listSandboxes
      .mockImplementationOnce(listOf(first))
      .mockImplementation(
        listOf({
          state: landing.state,
          displayName: "build-box",
          failureCode,
          operation: { ...resume, ...landing },
        }),
      );
  }

  it.each([
    ["sender", "a row with no evidence", "resume:provider_failed", null],
    ["sender", "an older server's row", null, "provider_failed"],
    ["joiner", "a row with no evidence", "resume:provider_failed", null],
    ["joiner", "an older server's row", null, "provider_failed"],
  ] as const)(
    "reports a %s's Resume rolled back to stopped in %s as a proved failure",
    async (caller, _row, failureCode, outcomeDetail) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      scriptLanding(
        binding,
        caller,
        { state: "stopped", outcomeCause: "failure", outcomeDetail },
        failureCode,
      );
      const wake = startSandboxWake(
        { client: new QueryClient(), signal: new AbortController().signal },
        getHostBindingSnapshot(),
        HOST_ID,
        "send",
      );
      await settleWake();
      await expect(wake).resolves.toMatchObject({
        kind: "failed",
        failureCode: failureCode ?? outcomeDetail,
      });
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(
        caller === "sender" ? 1 : 0,
      );
      expect(mocks.toastError.mock.calls[0]?.[0]).toBe(
        "Couldn't wake this sandbox",
      );
    },
  );

  it.each(["sender", "joiner"] as const)(
    "ends a %s's wake without sending again when its Resume lands at rest",
    async (caller) => {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      scriptLanding(
        binding,
        caller,
        { state: "suspended", outcomeCause: "verb" },
        null,
      );
      const wake = startSandboxWake(
        { client: new QueryClient(), signal: new AbortController().signal },
        getHostBindingSnapshot(),
        HOST_ID,
        "send",
      );
      await settleWake();
      await expect(wake).resolves.toEqual({ kind: "rested" });
      const reads = binding.auth.listSandboxes.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads);
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(
        caller === "sender" ? 1 : 0,
      );
      expect(mocks.toastError).not.toHaveBeenCalled();
      expect(mocks.toastWarning).not.toHaveBeenCalled();
    },
  );

  it("rejoins a Resume whose caller left before the server replied", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const reply = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb.mockReturnValue(reply.promise);
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    const owner = new AbortController();
    const first = startSandboxWake(
      { client: queryClient, signal: owner.signal },
      getHostBindingSnapshot(),
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    owner.abort();
    await expect(first).resolves.toBeNull();
    const second = startSandboxWake(
      { client: queryClient, signal: new AbortController().signal },
      getHostBindingSnapshot(),
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    binding.auth.listSandboxes.mockImplementation(listOf({ state: "awake" }));
    reply.resolve({ kind: "ok", settled: false, state: "resuming" });
    await settleWake();
    await expect(second).resolves.toEqual({ kind: "awake" });
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
  });

  it("keeps polling for a second caller and stops when both have left", async () => {
    const binding = createFakeSandboxBinding();
    // An accepted Resume moves the row: it reads resuming until it lands.
    binding.auth.listSandboxes.mockImplementation(() =>
      listOf({
        state:
          binding.auth.runSandboxVerb.mock.calls.length > 0
            ? "resuming"
            : "suspended",
      })(),
    );
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "resuming",
    });
    mocks.binding = binding;
    const opening = new AbortController();
    const sending = new AbortController();
    const first = startSandboxWake(
      { client: queryClient, signal: opening.signal },
      getHostBindingSnapshot(),
      HOST_ID,
      "open-terminal",
    );
    const second = startSandboxWake(
      { client: queryClient, signal: sending.signal },
      getHostBindingSnapshot(),
      HOST_ID,
      "send",
    );
    await vi.advanceTimersByTimeAsync(0);
    opening.abort();
    await expect(first).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    sending.abort();
    await expect(second).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("ends an accepted Resume as rested once a later read finds the row at rest with no operation to read", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const rows = [
      listOf({ state: "suspended", operation: null }),
      listOf({ state: "resuming", operation: null }),
      listOf({ state: "suspended", operation: null }),
    ];
    binding.auth.listSandboxes.mockImplementation(() => {
      const next = rows.shift();
      if (next === undefined) throw new Error("Read after the wake ended");
      return next();
    });
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "resuming",
    });
    let outcome: unknown = null;
    void startSandboxWake(
      { client: queryClient, signal: new AbortController().signal },
      getHostBindingSnapshot(),
      HOST_ID,
      "send",
    ).then((answer) => {
      outcome = answer;
    });

    await settleWake();
    expect(outcome).toBeNull();
    await settleWake();

    expect(outcome).toEqual({ kind: "rested" });
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it("does nothing, and says nothing, for a wake with no host binding", async () => {
    mocks.binding = null;

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    // Synchronous: no mutation was ever created.
    expect(wakeMutations()).toBe(0);
    await settleWake();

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

  it("joins a wake for hours and accepts its late answer", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const reply = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    scriptListUntilVerb(binding, "suspended");
    binding.auth.runSandboxVerb.mockReturnValue(reply.promise);
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000);
    expect(wakeMutations()).toBeGreaterThan(0);
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(0);
    reply.resolve({ kind: "ok", settled: true, state: "awake" });
    await settleWake();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(wakeMutations()).toBe(0);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it("offers Check again without retrying when the transport loses a wake reply", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({
        state: "suspended",
        displayName: "build-box",
        wakeBudgetMs: 300_000,
      }),
    );
    hangVerbUntilItsTimeout(binding, 0);
    wakeSandboxOnPick(sandboxOption("suspended", false), null);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(wakeMutations()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(SANDBOX_VERB_FETCH_TIMEOUT_MS - 300_000);
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    const [message, options] = mocks.toastWarning.mock.calls[0];
    expect(message).toBe("Cannot confirm yet");
    expect(options?.description).toBe(
      "We can't confirm whether build-box resumed yet.",
    );
    expect(options?.action?.label).toBe("Check again");
    options?.action?.onClick();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("reads the sandbox from the toast's Check again after the view that started the wake closed", async () => {
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended", displayName: "build-box" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "network-error",
      detail: "lost reply",
    });
    const tile = new AbortController();
    const wake = startSandboxWake(
      { client: new QueryClient(), signal: tile.signal },
      getHostBindingSnapshot(),
      HOST_ID,
      "open-terminal",
    );
    await settleWake();
    await expect(wake).resolves.toMatchObject({ kind: "unconfirmed" });
    const action = mocks.toastWarning.mock.calls[0]?.[1]?.action;
    expect(action?.label).toBe("Check again");
    tile.abort();
    const reads = binding.auth.listSandboxes.mock.calls.length;

    action?.onClick();
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads + 1);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });
});

describe("wakeSandboxOnPick across accounts", () => {
  const REGISTERED_HOSTS_KEY = ["auth", "registered-hosts"];

  interface Deferred<T> {
    readonly promise: Promise<T>;
    readonly resolve: (value: T) => void;
  }

  function deferred<T>(): Deferred<T> {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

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
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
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
    binding.directory.findById.mockReturnValue(sandboxHostEntry(HOST_ID, null));
    binding.auth.listSandboxes.mockImplementation(
      listOf({ state: "suspended" }),
    );
    binding.auth.runSandboxVerb.mockResolvedValue(
      refusal(402, "insufficient_credit"),
    );

    wakeSandboxOnPick(sandboxOption("suspended", false), null);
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
        SANDBOX_VERB_FETCH_TIMEOUT_MS,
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
