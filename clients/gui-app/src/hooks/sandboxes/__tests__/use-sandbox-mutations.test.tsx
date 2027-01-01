import { ChatSandboxDestroyedLine } from "@/components/chat/chat-sandbox-destroyed-line";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { SnapshotErrorBanner } from "@/components/epic-canvas/snapshots/snapshot-error-banner";
import {
  forgetEndedSandboxes,
  recordEndedSandboxes,
  recordListedSandboxStates,
  forgetListedSandboxStates,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ListRead } from "@traycer/protocol/common/list-read";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxListResponse,
  type SandboxSummary,
  type SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  listSandboxesViaHttp,
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  type SandboxAutomationOpenFetchResult,
  type SandboxLifecycleVerbFetchResult,
  type SandboxListFetchResult,
  type SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import {
  sandboxSummaryFixture,
  sandboxOperationFixture,
} from "./sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const state = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  refreshHostFleet: vi.fn(),
  requestFleetRefresh: vi.fn(),
  toastFromAuthError: vi.fn<(error: Error, title: string) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
  toastInfo: vi.fn<(message: string) => void>(),
  toastWarning: vi.fn<(message: string) => void>(),
  toastError: vi.fn<(message: string) => void>(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: state.toastSuccess,
    info: state.toastInfo,
    warning: state.toastWarning,
    error: state.toastError,
  },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => state.binding,
}));
// Loading the real host module above binds the real hook to the real
// `useHostBinding`; this one reads the fake binding's directory instead.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    state.binding?.directory.findById(hostId) ?? null,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: state.refreshHostFleet }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({
  requestFleetRefresh: state.requestFleetRefresh,
}));
vi.mock("@/lib/auth-error-toast", () => ({
  toastFromAuthError: state.toastFromAuthError,
}));

import { useAuthStore } from "@/stores/auth/auth-store";
import {
  endedSandboxHost,
  useEndedSandboxHostsStore,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";
import {
  useSandboxAutomationOpen,
  type SandboxAutomationOpened,
} from "@/hooks/sandboxes/use-sandbox-automation-open-mutation";
import {
  useSandboxDestroyBatch,
  type SandboxBatchOutcome,
  type SandboxBatchTarget,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import {
  useSandboxDestroy,
  type SandboxDestroyBatchGuard,
} from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { useSandboxKeep } from "@/hooks/sandboxes/use-sandbox-keep-mutation";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxPatch } from "@/hooks/sandboxes/use-sandbox-patch-mutation";
import {
  useSandboxVerb,
  type SandboxVerbOutcome,
} from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import {
  startSandboxWake,
  WAKE_TIMEOUT_MS,
} from "@/lib/sandboxes/sandbox-wake";
import { useSandboxWakeForOpenedTile } from "@/hooks/sandboxes/use-sandbox-wake-on-tile-open";

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = vi
    .spyOn(queryClient, "invalidateQueries")
    .mockResolvedValue(undefined);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { invalidate, queryClient, wrapper };
}

function invalidatedKeys(invalidate: Mock<QueryClient["invalidateQueries"]>) {
  return invalidate.mock.calls.map(([filters]) => filters?.queryKey);
}

const REGISTERED_HOSTS_KEY = ["auth", "registered-hosts"];
const COSTS_KEY = ["auth", "sandbox-costs"];

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-sbx-1",
}));
vi.mock("@/lib/epic-selectors", async (get) => ({
  ...(await get<typeof import("@/lib/epic-selectors")>()),
  useEpicRequestFreshSnapshot: () => () => {},
}));
vi.mock("@/lib/clock/use-server-clock-skew", () => ({
  useServerClockSkew: () => ({ verdict: "ok", offsetMs: 0 }),
}));

describe("useSandboxVerb", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
  });
  afterEach(cleanup);

  it("opts a direct resume into capacity waiting only for a supported row", async () => {
    const binding = createFakeSandboxBinding();
    state.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const summary = sandboxSummaryFixture({
      state: "suspended",
      capacityWaitSupported: true,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb(summary), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("resume");
    });

    expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
      "sbx_1",
      "resume",
      { gesture: null, waitForCapacity: true, answerOnceRecorded: true },
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
    );
  });

  it("attributes the held direct wake's two second list poll at the HTTP boundary", async () => {
    const binding = state.binding;
    if (binding === null) throw new Error("Expected a signed-in binding");
    vi.useFakeTimers();
    const send = vi.spyOn(globalThis, "fetch");
    onTestFinished(() => {
      send.mockRestore();
      signInAs(null);
      vi.useRealTimers();
    });
    signInAs("user-a");
    const { auth } = binding;
    auth.supportsCapacityWait.mockReturnValue(true);
    const summary = sandboxSummaryFixture({
      state: "suspended",
      capacityWaitSupported: true,
    });
    const started = deferred<void>();
    const held = deferred<SandboxLifecycleVerbFetchResult>();
    auth.runSandboxVerb.mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
    send.mockResolvedValue(
      Response.json({ sandboxes: [{ ...summary, state: "awake" }] }),
    );
    auth.listSandboxes.mockImplementation((read: ListRead | void) =>
      listSandboxesViaHttp("https://example.test", "fixture", null, read),
    );
    const { queryClient, wrapper } = setup();
    const key = sandboxQueryKeys.list(auth, "user-a");
    queryClient.setQueryDefaults(key, { staleTime: Infinity });
    queryClient.setQueryData(key, { sandboxes: [summary] });
    const { result } = renderHook(
      () => {
        useSandboxList(true);
        return useSandboxVerb(summary);
      },
      { wrapper },
    );
    let press: Promise<SandboxVerbOutcome>;
    await act(async () => {
      press = result.current.mutateAsync("resume");
      await started.promise;
    });
    expect(send).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => {
      held.resolve({ kind: "ok", settled: true, state: "awake" });
      await press;
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      new Headers(send.mock.calls[0][1]?.headers).get("x-traycer-list-read"),
    ).toBe("capacity-wake:timer");
  });

  it("leaves a Start that returns to rest before the first poll to the list", async () => {
    const binding = state.binding;
    if (binding === null) throw new Error("Expected a signed-in binding");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    binding.auth.runSandboxVerb.mockResolvedValueOnce({
      kind: "ok",
      settled: true,
      state: "stopped",
      wakeOperationId: "b5957226-e21d-49c7-b9da-cb2162f0505b",
    });
    const summary = sandboxSummaryFixture({
      state: "stopped",
      capacityWaitSupported: true,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb(summary), { wrapper });
    await act(async () => {
      expect(await result.current.mutateAsync("start")).toEqual({
        kind: "observed",
      });
    });
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  /**
   * A Settings Start pressed while an automatic tile open's Start for the same
   * stopped row is unanswered; the Start's own request answers `answer`.
   */
  async function startBesideTileOpen(
    answer: SandboxLifecycleVerbFetchResult,
  ): Promise<{
    readonly binding: FakeSandboxBinding;
    readonly press: Promise<SandboxVerbOutcome>;
  }> {
    const binding = state.binding;
    if (binding === null) throw new Error("Expected a signed-in binding");
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const summary = sandboxSummaryFixture({
      state: "stopped",
      capacityWaitSupported: true,
    });
    const entry = sandboxHostEntry(summary.hostId, null);
    if (entry.sandbox === null)
      throw new Error("Expected a sandbox directory row");
    const stopped: RemoteHostDirectoryEntry = {
      ...entry,
      sandbox: { ...entry.sandbox, state: "stopped" },
    };
    binding.directory.findById.mockReturnValue(stopped);
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [summary] },
    });
    const automatic = deferred<SandboxLifecycleVerbFetchResult>();
    binding.auth.runSandboxVerb
      .mockReturnValueOnce(automatic.promise)
      .mockResolvedValueOnce(answer);
    const { wrapper } = setup();
    renderHook(
      () => useSandboxWakeForOpenedTile(summary.hostId, "open-terminal"),
      { wrapper },
    );
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
    );

    const settings = renderHook(() => useSandboxVerb(summary), { wrapper });
    const started: { press: Promise<SandboxVerbOutcome> | null } = {
      press: null,
    };
    act(() => {
      started.press = settings.result.current.mutateAsync("start");
    });
    const { press } = started;
    if (press === null) throw new Error("The Start did not run");
    // A sign-in change ends the automatic wake, which never gets an answer.
    onTestFinished(async () => {
      act(() => {
        binding.signIn.accountGeneration += 1;
        useAuthStore.setState({ status: "signed-out", contextMetadata: null });
      });
      await press.catch(() => undefined);
    });
    return { binding, press };
  }

  it("sends a Start's own capacity-wait request while an automatic tile open's Start for the row is unanswered", async () => {
    const { binding } = await startBesideTileOpen({
      kind: "ok",
      settled: true,
      state: null,
    });

    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
    );
    expect(binding.auth.runSandboxVerb.mock.calls).toEqual([
      ["sbx_1", "start", "open-terminal", expect.any(Number)],
      [
        "sbx_1",
        "start",
        { gesture: null, waitForCapacity: true, answerOnceRecorded: true },
        SANDBOX_VERB_FETCH_TIMEOUT_MS,
      ],
    ]);
  });

  it("leaves a conflict on that Start, the tab's wake answering, to the list", async () => {
    const { press } = await startBesideTileOpen(
      refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
    );

    await expect(press).resolves.toEqual({ kind: "observed" });
  });

  describe("a Settings Start beside a Send's capacity-wait wake", () => {
    const WAKE_OPERATION_ID = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";

    interface WakeTransitionRecord {
      readonly operationId: string;
      readonly waitForCapacity: boolean;
    }

    interface SingleWakeServer {
      readonly binding: FakeSandboxBinding;
      readonly queryClient: QueryClient;
      readonly summary: SandboxSummary;
      readonly transitions: readonly WakeTransitionRecord[];
      readonly sendWake: (
        gesture: SandboxVerbGesture | null,
      ) => Promise<SandboxWakeOutcome | null>;
      readonly startPress: () => Promise<SandboxVerbOutcome>;
      readonly openTile: () => void;
      readonly recordFirstEarly: () => void;
      readonly completeWake: () => void;
    }

    beforeEach(() => {
      vi.useFakeTimers();
      signInAs("user-a");
      state.toastWarning.mockClear();
      state.toastError.mockClear();
    });

    afterEach(() => {
      signInAs(null);
      vi.useRealTimers();
    });

    function createSingleWakeServer(options: {
      readonly secondEarlyMode: "join-ok" | "conflict";
      readonly holdFirstEarly: boolean;
    }): SingleWakeServer {
      const binding = state.binding;
      if (binding === null) throw new Error("Expected a signed-in binding");
      binding.auth.supportsCapacityWait.mockReturnValue(true);
      const summary = sandboxSummaryFixture({
        state: "stopped",
        capacityWaitSupported: true,
      });
      const entry = sandboxHostEntry(summary.hostId, null);
      if (entry.sandbox === null)
        throw new Error("Expected a sandbox directory row");
      const stopped: RemoteHostDirectoryEntry = {
        ...entry,
        sandbox: { ...entry.sandbox, state: "stopped" },
      };
      binding.directory.findById.mockReturnValue(stopped);

      let currentRow: SandboxSummary = summary;
      const transitions: WakeTransitionRecord[] = [];
      let heldNonEarly: Deferred<SandboxLifecycleVerbFetchResult> | null = null;
      const firstEarly = options.holdFirstEarly
        ? deferred<SandboxLifecycleVerbFetchResult>()
        : null;

      const startingRow = (waitForCapacity: boolean): SandboxSummary => ({
        ...summary,
        state: "starting",
        lastTransitionAt: summary.lastTransitionAt + 1,
        wakeOperationId: WAKE_OPERATION_ID,
        ...(waitForCapacity
          ? {
              capacityWait: {
                operationId: WAKE_OPERATION_ID,
                since: summary.lastTransitionAt + 1,
              },
            }
          : {}),
      });

      binding.auth.listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: [currentRow] },
        }),
      );

      binding.auth.runSandboxVerb.mockImplementation(
        (_sandboxId, _verb, gestureOrPayload) => {
          const isRequestObject =
            typeof gestureOrPayload === "object" &&
            gestureOrPayload !== null &&
            "gesture" in gestureOrPayload;
          const waitForCapacity =
            isRequestObject && gestureOrPayload.waitForCapacity === true;
          const answerOnceRecorded =
            isRequestObject && gestureOrPayload.answerOnceRecorded === true;

          if (transitions.length === 0) {
            if (answerOnceRecorded && firstEarly !== null) {
              return firstEarly.promise;
            }
            transitions.push({
              operationId: WAKE_OPERATION_ID,
              waitForCapacity,
            });
            currentRow = startingRow(waitForCapacity);
            if (answerOnceRecorded) {
              return Promise.resolve({
                kind: "ok",
                settled: false,
                state: "starting",
                wakeOperationId: WAKE_OPERATION_ID,
                sandbox: currentRow,
              });
            }
            const held = deferred<SandboxLifecycleVerbFetchResult>();
            heldNonEarly = held;
            return held.promise;
          }

          if (options.secondEarlyMode === "conflict" && answerOnceRecorded) {
            return Promise.resolve(
              refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
            );
          }
          if (answerOnceRecorded) {
            return Promise.resolve({
              kind: "ok",
              settled: false,
              state: "starting",
              wakeOperationId: WAKE_OPERATION_ID,
              sandbox: currentRow,
            });
          }
          if (heldNonEarly !== null) return heldNonEarly.promise;
          const held = deferred<SandboxLifecycleVerbFetchResult>();
          heldNonEarly = held;
          return held.promise;
        },
      );

      const { queryClient, wrapper } = setup();
      queryClient.setQueryData<SandboxListResponse>(
        sandboxQueryKeys.list(binding.auth, "user-a"),
        { sandboxes: [summary] },
      );
      const wakeLauncher = renderHook(
        () => {
          const hostBinding = useHostBinding();
          const client = useQueryClient();
          return (gesture: SandboxVerbGesture | null) =>
            startSandboxWake(client, hostBinding, summary.hostId, gesture);
        },
        { wrapper },
      );
      const settings = renderHook(() => useSandboxVerb(summary), { wrapper });

      onTestFinished(() => {
        act(() => {
          binding.signIn.accountGeneration += 1;
          useAuthStore.setState({
            status: "signed-out",
            contextMetadata: null,
          });
        });
      });

      return {
        binding,
        queryClient,
        summary,
        transitions,
        sendWake: (gesture) => wakeLauncher.result.current(gesture),
        startPress: () => {
          const started: { press: Promise<SandboxVerbOutcome> | null } = {
            press: null,
          };
          act(() => {
            started.press = settings.result.current.mutateAsync("start");
          });
          if (started.press === null) throw new Error("The Start did not run");
          return started.press;
        },
        openTile: () => {
          renderHook(
            () => useSandboxWakeForOpenedTile(summary.hostId, "open-terminal"),
            { wrapper },
          );
        },
        recordFirstEarly: () => {
          if (firstEarly === null) return;
          if (transitions.length === 0) {
            transitions.push({
              operationId: WAKE_OPERATION_ID,
              waitForCapacity: true,
            });
            currentRow = startingRow(true);
          }
          firstEarly.resolve({
            kind: "ok",
            settled: false,
            state: "starting",
            wakeOperationId: WAKE_OPERATION_ID,
            sandbox: currentRow,
          });
        },
        completeWake: () => {
          currentRow = {
            ...summary,
            state: "awake",
            lastTransitionAt: summary.lastTransitionAt + 2,
            wakeOperationId: WAKE_OPERATION_ID,
          };
          heldNonEarly?.resolve({
            kind: "ok",
            settled: true,
            state: "awake",
            wakeOperationId: WAKE_OPERATION_ID,
            sandbox: currentRow,
          });
        },
      };
    }

    it("sends an early-answer Start request while a Send's capacity-wait request is held, settling Start promptly on one wake transition", async () => {
      const server = createSingleWakeServer({
        secondEarlyMode: "join-ok",
        holdFirstEarly: false,
      });

      const send = server.sendWake("send");
      let sendSettled = false;
      void send.then(() => {
        sendSettled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

      const press = server.startPress();
      await vi.advanceTimersByTimeAsync(0);

      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
      expect(server.binding.auth.runSandboxVerb.mock.calls).toEqual([
        [
          "sbx_1",
          "start",
          { gesture: "send", waitForCapacity: true },
          WAKE_TIMEOUT_MS,
        ],
        [
          "sbx_1",
          "start",
          { gesture: null, waitForCapacity: true, answerOnceRecorded: true },
          SANDBOX_VERB_FETCH_TIMEOUT_MS,
        ],
      ]);
      await expect(press).resolves.toEqual({ kind: "moving" });
      expect(sendSettled).toBe(false);
      expect(server.transitions).toEqual([
        { operationId: WAKE_OPERATION_ID, waitForCapacity: true },
      ]);
      expect(
        server.queryClient.getQueryData<SandboxListResponse>(
          sandboxQueryKeys.list(server.binding.auth, "user-a"),
        ),
      ).toEqual({
        sandboxes: [
          expect.objectContaining({
            id: "sbx_1",
            state: "starting",
            wakeOperationId: WAKE_OPERATION_ID,
            capacityWait: {
              operationId: WAKE_OPERATION_ID,
              since: server.summary.lastTransitionAt + 1,
            },
          }),
        ],
      });

      server.completeWake();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(send).resolves.toEqual({ kind: "awake" });
      expect(server.transitions).toHaveLength(1);
      expect(state.toastFromAuthError).not.toHaveBeenCalled();
      expect(state.toastError).not.toHaveBeenCalled();
    });

    it("settles Start quietly when the server answers 409 transition_conflict before the first list poll, and the next poll lists the capacity wait", async () => {
      const server = createSingleWakeServer({
        secondEarlyMode: "conflict",
        holdFirstEarly: false,
      });

      const send = server.sendWake("send");
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

      const firstPress = server.startPress();
      await vi.advanceTimersByTimeAsync(0);

      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
      await expect(firstPress).resolves.toEqual({ kind: "observed" });

      const secondPress = server.startPress();
      await vi.advanceTimersByTimeAsync(0);

      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(3);
      await expect(secondPress).resolves.toEqual({ kind: "observed" });
      expect(state.toastFromAuthError).not.toHaveBeenCalled();
      expect(state.toastError).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(
        server.queryClient.getQueryData<SandboxListResponse>(
          sandboxQueryKeys.list(server.binding.auth, "user-a"),
        ),
      ).toEqual({
        sandboxes: [
          expect.objectContaining({
            id: "sbx_1",
            state: "starting",
            wakeOperationId: WAKE_OPERATION_ID,
            capacityWait: {
              operationId: WAKE_OPERATION_ID,
              since: server.summary.lastTransitionAt + 1,
            },
          }),
        ],
      });

      server.completeWake();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(send).resolves.toEqual({ kind: "awake" });
      expect(server.transitions).toEqual([
        { operationId: WAKE_OPERATION_ID, waitForCapacity: true },
      ]);
    });

    it("reuses a held Send's capacity-wait request on a retry Send after an early-answer Start settled", async () => {
      const server = createSingleWakeServer({
        secondEarlyMode: "conflict",
        holdFirstEarly: false,
      });
      let listedRow: SandboxSummary = server.summary;
      server.binding.auth.listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: [listedRow] },
        }),
      );

      const firstSend = server.sendWake("send");
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

      const press = server.startPress();
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
      await expect(press).resolves.toEqual({ kind: "observed" });

      await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS);
      await expect(firstSend).resolves.toMatchObject({ kind: "failed" });

      const retrySend = server.sendWake("send");
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);

      listedRow = {
        ...server.summary,
        state: "awake",
        lastTransitionAt: server.summary.lastTransitionAt + 2,
        wakeOperationId: WAKE_OPERATION_ID,
      };
      server.completeWake();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(retrySend).resolves.toEqual({ kind: "awake" });
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
    });

    it("shares a pending Settings Start's early-answer request when a Send arrives after it", async () => {
      const server = createSingleWakeServer({
        secondEarlyMode: "join-ok",
        holdFirstEarly: true,
      });

      const press = server.startPress();
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

      const send = server.sendWake("send");
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

      server.recordFirstEarly();
      await vi.advanceTimersByTimeAsync(0);
      await expect(press).resolves.toEqual({ kind: "moving" });

      server.completeWake();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(send).resolves.toEqual({ kind: "awake" });
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(server.transitions).toEqual([
        { operationId: WAKE_OPERATION_ID, waitForCapacity: true },
      ]);
    });

    it("never shares or upgrades an automatic tile open's non-waiting request with a pending capacity-wait Start", async () => {
      const server = createSingleWakeServer({
        secondEarlyMode: "join-ok",
        holdFirstEarly: true,
      });

      const press = server.startPress();
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

      server.openTile();
      await vi.advanceTimersByTimeAsync(0);
      expect(server.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
      expect(server.binding.auth.runSandboxVerb.mock.calls).toEqual([
        [
          "sbx_1",
          "start",
          { gesture: null, waitForCapacity: true, answerOnceRecorded: true },
          SANDBOX_VERB_FETCH_TIMEOUT_MS,
        ],
        ["sbx_1", "start", "open-terminal", WAKE_TIMEOUT_MS],
      ]);

      server.recordFirstEarly();
      await vi.advanceTimersByTimeAsync(0);
      await expect(press).resolves.toEqual({ kind: "moving" });

      server.completeWake();
      await vi.advanceTimersByTimeAsync(2_000);
    });
  });

  describe("a Start answered while another wake's queue is listed", () => {
    const OTHER_OPERATION_ID = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";

    async function startAnsweredUnderQueue(
      answer: SandboxLifecycleVerbFetchResult,
    ): Promise<{ readonly press: Promise<SandboxVerbOutcome> }> {
      const binding = state.binding;
      if (binding === null) throw new Error("Expected a signed-in binding");
      binding.auth.supportsCapacityWait.mockReturnValue(true);
      const summary = sandboxSummaryFixture({
        state: "stopped",
        capacityWaitSupported: true,
      });
      const pending = deferred<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockReturnValueOnce(pending.promise);
      const { queryClient, wrapper } = setup();
      const { result } = renderHook(() => useSandboxVerb(summary), {
        wrapper,
      });
      const started: { press: Promise<SandboxVerbOutcome> | null } = {
        press: null,
      };
      act(() => {
        started.press = result.current.mutateAsync("start");
      });
      const { press } = started;
      if (press === null) throw new Error("The Start did not run");
      await waitFor(() =>
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
      );
      act(() => {
        queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, null), {
          sandboxes: [
            {
              ...summary,
              state: "starting",
              lastTransitionAt: summary.lastTransitionAt + 1,
              wakeOperationId: OTHER_OPERATION_ID,
              capacityWait: {
                operationId: OTHER_OPERATION_ID,
                since: summary.lastTransitionAt + 1,
              },
            },
          ],
        });
      });
      pending.resolve(answer);
      return { press };
    }

    it("rejects with this press's own refusal", async () => {
      const { press } = await startAnsweredUnderQueue(
        refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
      );

      await expect(press).rejects.toBeInstanceOf(SandboxOperationError);
    });

    it("leaves a transition conflict, the queued wake's own answer, to the list", async () => {
      const { press } = await startAnsweredUnderQueue(
        refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
      );

      await expect(press).resolves.toEqual({ kind: "observed" });
    });
  });

  it("sends the verb for its own sandbox and resolves settled on 200", async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });

    let outcome: SandboxVerbOutcome | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync("suspend");
    });

    expect(state.binding?.auth.runSandboxVerb).toHaveBeenCalledWith(
      "sbx_1",
      "suspend",
      { gesture: null, answerOnceRecorded: true },
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
    );
    expect(outcome).toEqual({ kind: "settled", state: null });
  });

  /** Answers the next press early with `row`, and lists `listed.row`. */
  function answerEarly(row: SandboxSummary): {
    readonly binding: FakeSandboxBinding;
    readonly listed: { row: SandboxSummary };
  } {
    const binding = state.binding;
    if (binding === null) throw new Error("Expected a signed-in binding");
    const listed = { row };
    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [listed.row] } }),
    );
    binding.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: row.state,
      sandbox: row,
    });
    return { binding, listed };
  }

  it("follows an early-answered Resume until the list says awake, the press being over at its answer", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const summary = sandboxSummaryFixture({ state: "suspended" });
    const { binding, listed } = answerEarly({
      ...summary,
      state: "resuming",
      wakeOperationId: "b5957226-e21d-49c7-b9da-cb2162f0505b",
      lastTransitionAt: summary.lastTransitionAt + 1,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb(summary), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("resume");
    });
    expect(binding.auth.listSandboxes).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    listed.row = { ...listed.row, state: "awake" };
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(binding.directory.refresh).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(20_000));

    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["suspend", "awake", "suspending"],
    ["stop", "awake", "stopping"],
  ] as const)("follows nothing after a %s", async (verb, from, to) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const summary = sandboxSummaryFixture({ state: from });
    const { binding } = answerEarly({
      ...summary,
      state: to,
      lastTransitionAt: summary.lastTransitionAt + 1,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb(summary), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(verb);
    });
    await act(() => vi.advanceTimersByTimeAsync(20_000));

    expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
  });

  it("resolves moving on 202", async () => {
    state.binding?.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "resuming",
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });

    let outcome: SandboxVerbOutcome | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync("resume");
    });
    expect(outcome).toEqual({ kind: "moving" });
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("swallows a 404 sandbox_not_found as gone: no error toast, but the lists still refresh", async () => {
    state.binding?.auth.runSandboxVerb.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });

    let outcome: SandboxVerbOutcome | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync("suspend");
    });

    expect(outcome).toEqual({ kind: "gone" });
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([
      REGISTERED_HOSTS_KEY,
      COSTS_KEY,
    ]);
  });

  it("refreshes every list on a refusal too, because a busy or conflicting row has moved", async () => {
    state.binding?.auth.runSandboxVerb.mockResolvedValue(
      refusal(409, "sandbox_busy"),
    );
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync("suspend")).rejects.toThrow(
        "It's in use",
      );
    });

    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([
      REGISTERED_HOSTS_KEY,
      COSTS_KEY,
    ]);
  });

  it("keeps a refused resume on the row without a toast", async () => {
    state.binding?.auth.runSandboxVerb.mockResolvedValue(
      refusal(402, "sandbox_frozen"),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync("resume")).rejects.toThrow(
        "This sandbox is out of credits. Add credits to wake it.",
      );
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("fails with a sign-in message, calling nothing, when no one is signed in", async () => {
    state.binding = null;
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync("stop")).rejects.toThrow(
        "Sign in to change this sandbox.",
      );
    });
    expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("useSandboxAutomationOpen", () => {
  const OPENED = {
    kind: "ok",
    sandbox: sandboxSummaryFixture({ kind: "automation" }),
  } as const;

  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
  });
  afterEach(cleanup);

  it("opens through the auth service and resolves the row, settled,, refreshing the directory and the registered-hosts prefix", async () => {
    state.binding?.auth.openSandboxAutomation.mockResolvedValue({
      ...OPENED,
      settled: true,
    });
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
      wrapper,
    });

    let outcome: SandboxAutomationOpened | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync(null);
    });

    expect(outcome).toEqual({ sandbox: OPENED.sandbox, settled: true });
    expect(state.binding?.auth.openSandboxAutomation).toHaveBeenCalledTimes(1);
    expect(state.binding?.auth.openSandboxAutomation).toHaveBeenCalledWith(
      null,
    );
    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([REGISTERED_HOSTS_KEY]);
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("resolves the row, not settled, while it is still moving (202)", async () => {
    state.binding?.auth.openSandboxAutomation.mockResolvedValue({
      ...OPENED,
      settled: false,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
      wrapper,
    });

    let outcome: SandboxAutomationOpened | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync(null);
    });
    expect(outcome).toEqual({ sandbox: OPENED.sandbox, settled: false });
  });

  describe("the lists after an open", () => {
    const OPERATION = "7d1a4a55-6a0e-4a36-8f3c-2f0a0d1c9b42";

    beforeEach(() => {
      vi.useFakeTimers();
    });
    // A follow or a catch-up left under way would run on into the next test.
    afterEach(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
      vi.useRealTimers();
    });

    /** An open answered with `row`; the sandbox list then answers `listed.row`. */
    async function openedWith(row: SandboxSummary, settled: boolean) {
      const binding = createFakeSandboxBinding();
      state.binding = binding;
      const listed = { row };
      binding.auth.listSandboxes.mockImplementation(() =>
        Promise.resolve({ kind: "ok", response: { sandboxes: [listed.row] } }),
      );
      binding.auth.openSandboxAutomation.mockResolvedValue({
        kind: "ok",
        sandbox: row,
        settled,
      });
      const { wrapper, invalidate } = setup();
      const { result } = renderHook(() => useSandboxAutomationOpen("inline"), {
        wrapper,
      });
      await act(async () => {
        await result.current.mutateAsync(null);
      });
      return { binding, listed, invalidate };
    }

    function pod(facts: Partial<SandboxSummary>): SandboxSummary {
      return sandboxSummaryFixture({
        kind: "automation",
        wakeOperationId: OPERATION,
        ...facts,
      });
    }

    it("reads the computer lists again after an awake answer while they don't have the new computer", async () => {
      const { binding, invalidate } = await openedWith(
        pod({ state: "awake" }),
        true,
      );
      expect(binding.directory.refresh).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTimeAsync(1_500));
      expect(binding.directory.refresh).toHaveBeenCalledTimes(3);
      expect(invalidatedKeys(invalidate)).toEqual([
        REGISTERED_HOSTS_KEY,
        REGISTERED_HOSTS_KEY,
        REGISTERED_HOSTS_KEY,
      ]);
      expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
    });

    it.each(["starting", "creating"] as const)(
      "refreshes at once after a 202 with a %s row, then follows it until awake",
      async (rowState) => {
        const { binding, listed, invalidate } = await openedWith(
          pod({ state: rowState }),
          false,
        );
        expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
        expect(invalidatedKeys(invalidate)).toEqual([REGISTERED_HOSTS_KEY]);

        await act(() => vi.advanceTimersByTimeAsync(2_000));
        expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
        expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
        listed.row = {
          ...listed.row,
          state: "awake",
          lastTransitionAt: listed.row.lastTransitionAt + 1,
        };
        await act(() => vi.advanceTimersByTimeAsync(2_000));
        expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
        expect(binding.directory.refresh).toHaveBeenCalledTimes(2);
        expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ["frozen", pod({ state: "starting", frozen: true })],
      ["stopping", pod({ state: "stopping" })],
    ])(
      "refreshes once and follows nothing after a 202 with a %s row",
      async (_row, row) => {
        const { binding, invalidate } = await openedWith(row, false);
        await act(() => vi.advanceTimersByTimeAsync(20_000));

        expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
        expect(invalidatedKeys(invalidate)).toEqual([REGISTERED_HOSTS_KEY]);
        expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
      },
    );

    it("reads nothing for an open that ends under another account", async () => {
      const binding = createFakeSandboxBinding();
      state.binding = binding;
      const answer = Promise.withResolvers<SandboxAutomationOpenFetchResult>();
      binding.auth.openSandboxAutomation.mockReturnValue(answer.promise);
      signInAs("user-a");
      onTestFinished(() => signInAs(null));
      const { wrapper, invalidate } = setup();
      const { result } = renderHook(() => useSandboxAutomationOpen("inline"), {
        wrapper,
      });

      act(() => {
        result.current.mutate(null);
      });
      await act(() => vi.advanceTimersByTimeAsync(0));
      signInAs("user-b");
      answer.resolve({
        kind: "ok",
        sandbox: pod({ state: "awake" }),
        settled: true,
      });
      await act(() => vi.advanceTimersByTimeAsync(20_000));

      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1);
      expect(binding.directory.refresh).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
      expect(binding.auth.listSandboxes).not.toHaveBeenCalled();
    });
  });

  it("toasts on a refusal and still refreshes", async () => {
    state.binding?.auth.openSandboxAutomation.mockResolvedValue(
      refusal(503, "provider_unavailable"),
    );
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
      wrapper,
    });

    await act(async () => {
      await expect(result.current.mutateAsync(null)).rejects.toThrow();
    });

    expect(state.toastFromAuthError).toHaveBeenCalledTimes(1);
    expect(state.toastFromAuthError.mock.calls[0][1]).toBe(
      "Couldn't start Automations. Retry it from Settings ▸ Sandboxes.",
    );
    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([REGISTERED_HOSTS_KEY]);
  });

  it("opens a team's pod by its environment and ordinal, and toasts a refusal under the pod title", async () => {
    const target = { environmentId: "env_team", ordinal: 2 };
    state.binding?.auth.openSandboxAutomation.mockResolvedValueOnce({
      ...OPENED,
      settled: true,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
      wrapper,
    });

    let outcome: SandboxAutomationOpened | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync(target);
    });
    expect(outcome).toEqual({ sandbox: OPENED.sandbox, settled: true });
    expect(state.binding?.auth.openSandboxAutomation).toHaveBeenCalledWith(
      target,
    );

    state.binding?.auth.openSandboxAutomation.mockResolvedValueOnce({
      ...refusal(409, "team_pods_full"),
      message: "Every pod of Alpha is full. Ask an admin to add one.",
    });
    await act(async () => {
      await expect(result.current.mutateAsync(target)).rejects.toThrow(
        "Every pod of Alpha is full. Ask an admin to add one.",
      );
    });
    expect(state.toastFromAuthError).toHaveBeenCalledTimes(1);
    expect(state.toastFromAuthError.mock.calls[0][1]).toBe(
      "Couldn't open this team sandbox.",
    );
  });

  describe("the hook's own toast for a team pod", () => {
    const TARGET = { environmentId: "env_team", ordinal: 2 };

    beforeEach(() => {
      state.toastSuccess.mockClear();
      state.toastInfo.mockClear();
    });

    it("says the pod is open once it settles, though the call passed no callbacks", async () => {
      state.binding?.auth.openSandboxAutomation.mockResolvedValue({
        ...OPENED,
        settled: true,
      });
      const { wrapper } = setup();
      const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
        wrapper,
      });

      act(() => {
        result.current.mutate(TARGET);
      });

      await waitFor(() => {
        expect(state.toastSuccess).toHaveBeenCalledWith(
          "The team sandbox is open",
        );
      });
      expect(state.toastSuccess).toHaveBeenCalledTimes(1);
      expect(state.toastInfo).not.toHaveBeenCalled();
    });

    it("says it is opening while the row is still moving (202)", async () => {
      state.binding?.auth.openSandboxAutomation.mockResolvedValue({
        ...OPENED,
        settled: false,
      });
      const { wrapper } = setup();
      const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
        wrapper,
      });

      act(() => {
        result.current.mutate(TARGET);
      });

      await waitFor(() => {
        expect(state.toastInfo).toHaveBeenCalledWith(
          "Opening the team sandbox…",
        );
      });
      expect(state.toastSuccess).not.toHaveBeenCalled();
    });

    it("toasts nothing for the person's own Automations entry (a null target)", async () => {
      state.binding?.auth.openSandboxAutomation.mockResolvedValue({
        ...OPENED,
        settled: true,
      });
      const { wrapper } = setup();
      const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
        wrapper,
      });

      await act(async () => {
        await result.current.mutateAsync(null);
      });

      expect(state.toastSuccess).not.toHaveBeenCalled();
      expect(state.toastInfo).not.toHaveBeenCalled();
    });

    it("says nothing of an open that ends under another account", async () => {
      let finish: () => void = () => undefined;
      state.binding?.auth.openSandboxAutomation.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ ...OPENED, settled: true });
          }),
      );
      signInAs("user-a");
      const { wrapper, queryClient } = setup();
      const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
        wrapper,
      });

      act(() => {
        result.current.mutate(TARGET);
      });
      await waitFor(() => {
        expect(state.binding?.auth.openSandboxAutomation).toHaveBeenCalled();
      });
      signInAs("user-b");
      await act(async () => {
        finish();
        await Promise.resolve();
      });
      // Settled, so its `onSuccess` has run and chosen silence.
      await mutationEnded(queryClient);

      expect(state.toastSuccess).not.toHaveBeenCalled();
      expect(state.toastInfo).not.toHaveBeenCalled();
      signInAs(null);
    });
  });

  it("fails with a sign-in message, calling nothing, when no one is signed in", async () => {
    state.binding = null;
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxAutomationOpen("toast"), {
      wrapper,
    });
    await act(async () => {
      await expect(result.current.mutateAsync(null)).rejects.toThrow(
        "Sign in to start Automations.",
      );
    });
  });
});

describe("useSandboxPatch", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
  });
  afterEach(cleanup);

  const REQUEST = {
    displayName: null,
    idleMinutes: 45,
    destroyAfterRestingMinutes: 0,
  };

  it("keeps the confirmed payer on the cached row when the following list read fails", async () => {
    onTestFinished(() => signInAs(null));
    signInAs("user-a");
    const binding = createFakeSandboxBinding();
    state.binding = binding;
    const { queryClient, wrapper } = setup();
    const key = sandboxQueryKeys.list(binding.auth, "user-a");
    const row = sandboxSummaryFixture({
      id: "sbx_1",
      state: "stopped",
      payerTeamId: null,
    });
    queryClient.setQueryData(key, { sandboxes: [row] });
    const updated = { ...row, payerTeamId: "acme" };
    binding.auth.patchSandbox.mockResolvedValue({
      kind: "ok",
      settled: true,
      sandbox: updated,
    });
    const { result } = renderHook(() => useSandboxPatch(row.id), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        ...REQUEST,
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
        accountContext: { type: "TEAM", teamId: "acme" },
      });
    });
    await expect(
      queryClient.fetchQuery({
        queryKey: key,
        queryFn: () => Promise.reject(new Error("offline")),
        retry: false,
      }),
    ).rejects.toThrow("offline");
    expect(queryClient.getQueryData(key)).toEqual({ sandboxes: [updated] });
  });

  it("saves the request for its own sandbox and refreshes the lists and the cost view", async () => {
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxPatch("sbx_1"), {
      wrapper,
    });

    let outcome: string | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync(REQUEST);
    });

    expect(state.binding?.auth.patchSandbox).toHaveBeenCalledWith(
      "sbx_1",
      REQUEST,
    );
    expect(outcome).toBe("saved");
    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([
      REGISTERED_HOSTS_KEY,
      COSTS_KEY,
    ]);
  });

  it.each([
    [
      400,
      "payer_not_available",
      "That team can no longer pay for this sandbox.",
    ],
    [404, "sandbox_not_found", "This sandbox has already been removed."],
    [
      409,
      "sandbox_transition_conflict",
      "Wait until this sandbox stops to change who pays.",
    ],
  ] as const)(
    "shows the server's sentence for a payer change refused with %s %s",
    async (status, code, message) => {
      state.binding?.auth.patchSandbox.mockResolvedValue({
        ...refusal(status, code),
        message,
      });
      const { wrapper } = setup();
      const { result } = renderHook(() => useSandboxPatch("sbx_1"), {
        wrapper,
      });
      await act(async () => {
        await expect(
          result.current.mutateAsync({
            displayName: null,
            idleMinutes: null,
            destroyAfterRestingMinutes: null,
            accountContext: { type: "TEAM", teamId: "acme" },
          }),
        ).rejects.toThrow(message);
      });
      expect(state.toastFromAuthError).toHaveBeenCalledWith(
        expect.objectContaining({ message }),
        "Couldn't change who pays.",
      );
    },
  );

  it("resolves gone on a 404 sandbox_not_found, with no toast", async () => {
    state.binding?.auth.patchSandbox.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxPatch("sbx_1"), {
      wrapper,
    });

    let outcome: string | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync(REQUEST);
    });
    expect(outcome).toBe("gone");
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("toasts any other refusal under its own title", async () => {
    state.binding?.auth.patchSandbox.mockResolvedValue(
      refusal(409, "sandbox_transition_conflict"),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxPatch("sbx_1"), {
      wrapper,
    });

    await act(async () => {
      await expect(result.current.mutateAsync(REQUEST)).rejects.toThrow();
    });
    expect(state.toastFromAuthError.mock.lastCall?.[1]).toBe(
      "Couldn't save the sandbox's settings.",
    );
  });
});

describe("useSandboxKeep", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
  });
  afterEach(cleanup);

  it("keeps its own sandbox and refreshes the lists and the cost view", async () => {
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxKeep("sbx_1"), {
      wrapper,
    });

    let outcome: string | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync();
    });

    expect(state.binding?.auth.keepSandbox).toHaveBeenCalledWith("sbx_1");
    expect(outcome).toBe("kept");
    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([
      REGISTERED_HOSTS_KEY,
      COSTS_KEY,
    ]);
  });

  it("resolves gone when the idle timer destroyed the row first, with no toast", async () => {
    state.binding?.auth.keepSandbox.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxKeep("sbx_1"), {
      wrapper,
    });

    let outcome: string | null = null;
    await act(async () => {
      outcome = await result.current.mutateAsync();
    });
    expect(outcome).toBe("gone");
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
  });
});

const DESTROYED_SANDBOX = {
  id: "sbx_1",
  hostId: "host-sbx-1",
  displayName: "build-box",
};

function batchTarget(
  sandboxId: string,
  guard: SandboxDestroyBatchGuard,
): SandboxBatchTarget {
  return { sandboxId, hostId: `host-${sandboxId}`, name: sandboxId, guard };
}

function listRows(rows: readonly SandboxSummary[]): void {
  state.binding?.auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [...rows] },
  });
}

/** Starts one batch; settles with each target's outcome, in target order. */
function startBatch(
  targets: readonly SandboxBatchTarget[],
): Promise<SandboxBatchOutcome[]> {
  const { wrapper } = setup();
  const { result } = renderHook(() => useSandboxDestroyBatch(), { wrapper });
  let outcomes: Promise<SandboxBatchOutcome[]> = Promise.resolve([]);
  act(() => {
    outcomes = result.current
      .mutateAsync({ targets, startedBy: null })
      .then((results) => results.map((entry) => entry.outcome));
  });
  return outcomes;
}

/** Runs one batch to its end. */
async function runBatch(
  targets: readonly SandboxBatchTarget[],
): Promise<SandboxBatchOutcome[]> {
  const pending = startBatch(targets);
  let outcomes: SandboxBatchOutcome[] = [];
  await act(async () => {
    outcomes = await pending;
  });
  return outcomes;
}

/** Runs `send`, then everything it set going that needs no further answer. */
async function answered(send: () => void): Promise<void> {
  await act(() => {
    send();
    return Promise.resolve();
  });
}

/** Suspended sandboxes `sbx_1` on, and an `idle` target for each. */
function idleBatch(count: number) {
  const ids = Array.from({ length: count }, (_, index) => `sbx_${index + 1}`);
  return {
    rows: ids.map((id) => sandboxSummaryFixture({ id, state: "suspended" })),
    targets: ids.map((id) => batchTarget(id, "idle")),
  };
}

/**
 * Leaves the first `count` destroys unanswered, so the targets after them wait;
 * each entry of the result answers one. Later destroys answer at once.
 */
function holdDestroys(count: number): (() => void)[] {
  const releases: (() => void)[] = [];
  state.binding?.auth.destroySandbox.mockImplementation(() => {
    if (releases.length >= count) {
      return Promise.resolve({ kind: "ok", settled: true });
    }
    return new Promise((resolve) => {
      releases.push(() => resolve({ kind: "ok", settled: true }));
    });
  });
  return releases;
}

describe("useSandboxDestroyBatch", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
  });
  afterEach(() => {
    cleanup();
    signInAs(null);
  });

  it("skips a row another member resumed while the batch destroyed the one before it", async () => {
    const idle = (id: string) =>
      sandboxSummaryFixture({ id, burst: true, state: "suspended" });
    // The batch reads the list once. A row that wakes after that snapshot is
    // refused by the server, and that refusal is the skip.
    state.binding?.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [idle("sbx_1"), idle("sbx_2")] },
    });
    state.binding?.auth.destroySandbox.mockImplementation((sandboxId) => {
      if (sandboxId === "sbx_2") {
        return Promise.resolve(refusal(409, "sandbox_transition_conflict"));
      }
      return Promise.resolve({ kind: "ok", settled: true });
    });
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxDestroyBatch(), { wrapper });

    let outcomes: readonly string[] = [];
    await act(async () => {
      const results = await result.current.mutateAsync({
        targets: [
          {
            sandboxId: "sbx_1",
            hostId: "host-sbx_1",
            name: "one",
            guard: "idle",
          },
          {
            sandboxId: "sbx_2",
            hostId: "host-sbx_2",
            name: "two",
            guard: "idle",
          },
        ],
        startedBy: null,
      });
      outcomes = results.map((entry) => entry.outcome.kind);
    });

    expect(state.binding?.auth.destroySandbox).toHaveBeenCalledTimes(2);
    expect(state.binding?.auth.destroySandbox).toHaveBeenCalledWith(
      "sbx_1",
      true,
      true,
    );
    expect(state.binding?.auth.destroySandbox).toHaveBeenCalledWith(
      "sbx_2",
      true,
      true,
    );
    expect(outcomes).toEqual(["destroyed", "skipped"]);
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([
      REGISTERED_HOSTS_KEY,
      COSTS_KEY,
    ]);
  });

  it("reports mixed results once and refreshes once while retaining each row's outcome", async () => {
    signInAs("user-a");
    state.binding?.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_1",
            burst: true,
            state: "suspended",
          }),
          sandboxSummaryFixture({
            id: "sbx_2",
            burst: true,
            state: "stopped",
          }),
        ],
      },
    });
    state.binding?.auth.destroySandbox
      .mockResolvedValueOnce({ kind: "ok", settled: true })
      .mockResolvedValueOnce(refusal(503, "provider_unavailable"));
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(
      () => ({
        batch: useSandboxDestroyBatch(),
        failedRow: useSandboxOperation("sbx_2"),
      }),
      { wrapper },
    );

    await act(async () => {
      await result.current.batch.mutateAsync({
        targets: [
          {
            sandboxId: "sbx_1",
            hostId: "host-sbx_1",
            name: "one",
            guard: "idle",
          },
          {
            sandboxId: "sbx_2",
            hostId: "host-sbx_2",
            name: "two",
            guard: "idle",
          },
        ],
        startedBy: "user-a",
      });
    });

    await waitFor(() => {
      expect(
        result.current.batch.data?.map(({ sandboxId, outcome }) => ({
          sandboxId,
          outcome,
        })),
      ).toEqual([
        { sandboxId: "sbx_1", outcome: { kind: "destroyed" } },
        {
          sandboxId: "sbx_2",
          outcome: {
            kind: "failed",
            message: "Sandboxes aren't available right now. Try again later.",
          },
        },
      ]);
      expect(result.current.failedRow).toMatchObject({
        kind: "failed",
        verb: "destroy",
        code: "provider_unavailable",
      });
    });
    expect.soft(state.toastFromAuthError).not.toHaveBeenCalled();
    expect.soft(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect.soft(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
    expect
      .soft(invalidatedKeys(invalidate))
      .toEqual([REGISTERED_HOSTS_KEY, COSTS_KEY]);
  });

  it("leaves a target sent as idle that the fresh list shows awake, sending nothing", async () => {
    listRows([sandboxSummaryFixture({ state: "awake" })]);

    expect(await runBatch([batchTarget("sbx_1", "idle")])).toEqual([
      { kind: "skipped", message: "no longer idle, left as it is" },
    ]);
    expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("sends each target of a mixed batch under its own guard", async () => {
    listRows([
      sandboxSummaryFixture({ id: "sbx_1", state: "awake" }),
      sandboxSummaryFixture({ id: "sbx_2", state: "suspended" }),
      sandboxSummaryFixture({ id: "sbx_3", state: "stopped" }),
      sandboxSummaryFixture({ id: "sbx_4", state: "awake", frozen: true }),
    ]);

    expect(
      await runBatch([
        batchTarget("sbx_1", "none"),
        batchTarget("sbx_2", "idle"),
        batchTarget("sbx_3", "offline"),
        batchTarget("sbx_4", "out-of-credits"),
      ]),
    ).toEqual(Array.from({ length: 4 }, () => ({ kind: "destroyed" })));
    expect(state.binding?.auth.destroySandbox.mock.calls).toEqual([
      ["sbx_1", false, true],
      ["sbx_2", true, true],
      ["sbx_3", "offline", true],
      ["sbx_4", false, true],
    ]);
  });

  it("leaves a target that is no longer out of credits, sending nothing", async () => {
    listRows([sandboxSummaryFixture({ state: "suspended", frozen: false })]);

    expect(await runBatch([batchTarget("sbx_1", "out-of-credits")])).toEqual([
      { kind: "skipped", message: "no longer out of credits, left as it is" },
    ]);
    expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });

  it.each(["none", "out-of-credits"] as const)(
    "reports a transition conflict on a target guarded %s as failed, not skipped",
    async (guard) => {
      listRows([sandboxSummaryFixture({ state: "awake", frozen: true })]);
      state.binding?.auth.destroySandbox.mockResolvedValue(
        refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
      );

      expect(await runBatch([batchTarget("sbx_1", guard)])).toMatchObject([
        { kind: "failed" },
      ]);
    },
  );

  it("leaves a target guarded offline that the list shows suspended, sending nothing", async () => {
    listRows([sandboxSummaryFixture({ state: "suspended" })]);

    expect(await runBatch([batchTarget("sbx_1", "offline")])).toEqual([
      { kind: "skipped", message: "no longer idle, left as it is" },
    ]);
    expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("has no more than six destroys in flight at once", async () => {
    const { rows, targets } = idleBatch(8);
    listRows(rows);
    const releases = holdDestroys(8);
    const pending = startBatch(targets);
    await waitFor(() => expect(releases).toHaveLength(6));

    await answered(releases[0]);
    await waitFor(() => expect(releases).toHaveLength(7));
    await answered(releases[1]);
    await waitFor(() => expect(releases).toHaveLength(8));
    await answered(() => releases.slice(2).forEach((release) => release()));
    expect(await pending).toHaveLength(8);
  });

  it("leaves a target sent as idle that has run out of credits, sending nothing", async () => {
    listRows([sandboxSummaryFixture({ state: "suspended", frozen: true })]);

    expect(await runBatch([batchTarget("sbx_1", "idle")])).toEqual([
      { kind: "skipped", message: "now out of credits, left as it is" },
    ]);
    expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });

  describe.each([
    { guard: "not-awake", frozen: false },
    { guard: "out-of-credits-asleep", frozen: true },
  ] as const)("a target guarded $guard", ({ guard, frozen }) => {
    it.each(["awake", "suspending", "stopping"] as const)(
      "is left, sending nothing, when the list shows it %s",
      async (rowState) => {
        listRows([sandboxSummaryFixture({ state: rowState, frozen })]);

        expect(await runBatch([batchTarget("sbx_1", guard)])).toEqual([
          { kind: "skipped", message: "now awake, left as it is" },
        ]);
        expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
      },
    );

    it("is destroyed, with no server condition, when the list shows it at rest", async () => {
      listRows([sandboxSummaryFixture({ state: "suspended", frozen })]);

      expect(await runBatch([batchTarget("sbx_1", guard)])).toEqual([
        { kind: "destroyed" },
      ]);
      expect(state.binding?.auth.destroySandbox.mock.calls).toEqual([
        ["sbx_1", false, true],
      ]);
    });
  });

  it("leaves a target sent as asleep and out of credits whose credits are back, sending nothing", async () => {
    listRows([sandboxSummaryFixture({ state: "suspended", frozen: false })]);

    expect(
      await runBatch([batchTarget("sbx_1", "out-of-credits-asleep")]),
    ).toEqual([
      { kind: "skipped", message: "no longer out of credits, left as it is" },
    ]);
    expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });

  describe("in a batch that outlasts its first read of the list", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      { age: 5_000, reads: 2, outcome: "skipped" },
      { age: 4_999, reads: 1, outcome: "destroyed" },
    ])(
      "reads the list $reads time(s) when the answer is $age ms old, and a target woken since is $outcome",
      async ({ age, reads, outcome }) => {
        const { rows, targets } = idleBatch(7);
        listRows(rows);
        const releases = holdDestroys(6);
        const pending = startBatch(targets);
        await waitFor(() => expect(releases).toHaveLength(6));
        listRows([
          ...rows.slice(0, 6),
          sandboxSummaryFixture({ id: "sbx_7", state: "awake" }),
        ]);
        vi.setSystemTime(Date.now() + age);

        await answered(releases[0]);
        await answered(() => releases.slice(1).forEach((release) => release()));

        expect((await pending)[6].kind).toBe(outcome);
        expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(reads);
      },
    );

    it("reads the list once for targets sent together", async () => {
      const { rows, targets } = idleBatch(8);
      listRows(rows);
      const releases = holdDestroys(6);
      const pending = startBatch(targets);
      await waitFor(() => expect(releases).toHaveLength(6));
      const again = deferred<SandboxListFetchResult>();
      state.binding?.auth.listSandboxes.mockReturnValueOnce(again.promise);
      vi.setSystemTime(Date.now() + 5_000);

      await answered(() => releases.forEach((release) => release()));
      await answered(() =>
        again.resolve({ kind: "ok", response: { sandboxes: rows } }),
      );

      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(2);
      expect(await pending).toEqual(
        Array.from({ length: 8 }, () => ({ kind: "destroyed" })),
      );
    });

    it("counts a read's age from its start: a slow answer serves those waiting for it, and the next target reads again", async () => {
      const { rows, targets } = idleBatch(9);
      listRows(rows);
      const releases = holdDestroys(6);
      const pending = startBatch(targets);
      await waitFor(() => expect(releases).toHaveLength(6));
      const slow = deferred<SandboxListFetchResult>();
      listRows([
        ...rows.slice(0, 8),
        sandboxSummaryFixture({ id: "sbx_9", state: "awake" }),
      ]);
      state.binding?.auth.listSandboxes.mockReturnValueOnce(slow.promise);
      vi.setSystemTime(Date.now() + 5_000);
      await answered(() => {
        releases[0]();
        releases[1]();
      });

      vi.setSystemTime(Date.now() + 5_000);
      await answered(() =>
        slow.resolve({ kind: "ok", response: { sandboxes: rows } }),
      );
      await answered(() => releases.slice(2).forEach((release) => release()));

      expect((await pending).map((outcome) => outcome.kind)).toEqual([
        ...Array.from({ length: 8 }, () => "destroyed"),
        "skipped",
      ]);
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(3);
    });

    it("does not share a read still in flight once it is 5000 ms old", async () => {
      const { rows, targets } = idleBatch(8);
      listRows(rows);
      const releases = holdDestroys(6);
      const pending = startBatch(targets);
      await waitFor(() => expect(releases).toHaveLength(6));
      const slow = deferred<SandboxListFetchResult>();
      state.binding?.auth.listSandboxes.mockReturnValueOnce(slow.promise);
      vi.setSystemTime(Date.now() + 5_000);
      await answered(releases[0]);

      listRows([
        ...rows.slice(0, 7),
        sandboxSummaryFixture({ id: "sbx_8", state: "awake" }),
      ]);
      vi.setSystemTime(Date.now() + 5_000);
      await answered(releases[1]);
      await answered(() =>
        slow.resolve({ kind: "ok", response: { sandboxes: rows } }),
      );
      await answered(() => releases.slice(2).forEach((release) => release()));

      expect((await pending).map((outcome) => outcome.kind)).toEqual([
        ...Array.from({ length: 7 }, () => "destroyed"),
        "skipped",
      ]);
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(3);
    });

    it("fails only the targets that shared a failed read, and reads again for the next", async () => {
      const { rows, targets } = idleBatch(9);
      listRows(rows);
      const releases = holdDestroys(6);
      const pending = startBatch(targets);
      await waitFor(() => expect(releases).toHaveLength(6));
      const again = deferred<SandboxListFetchResult>();
      state.binding?.auth.listSandboxes.mockReturnValueOnce(again.promise);
      vi.setSystemTime(Date.now() + 5_000);

      await answered(() => {
        releases[0]();
        releases[1]();
      });
      await answered(() =>
        again.resolve({ kind: "network-error", detail: "temporary outage" }),
      );
      await answered(() => releases.slice(2).forEach((release) => release()));

      expect((await pending).map((outcome) => outcome.kind)).toEqual([
        ...Array.from({ length: 6 }, () => "destroyed"),
        "failed",
        "failed",
        "destroyed",
      ]);
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(3);
    });
  });
});

describe("useSandboxDestroy", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
  });
  afterEach(cleanup);

  it("resolves true when the row is gone on 200 and refreshes the lists", async () => {
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxDestroy(DESTROYED_SANDBOX), {
      wrapper,
    });

    let gone: boolean | null = null;
    await act(async () => {
      gone = await result.current.mutateAsync();
    });

    expect(state.binding?.auth.destroySandbox).toHaveBeenCalledWith(
      "sbx_1",
      false,
      true,
    );
    expect(gone).toBe(true);
    expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([REGISTERED_HOSTS_KEY]);
  });

  it("resolves false on 202, the row still destroying", async () => {
    state.binding?.auth.destroySandbox.mockResolvedValue({
      kind: "ok",
      settled: false,
    });
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxDestroy(DESTROYED_SANDBOX), {
      wrapper,
    });

    let gone: boolean | null = null;
    await act(async () => {
      gone = await result.current.mutateAsync();
    });
    expect(gone).toBe(false);
  });

  it("resolves true on a 404 sandbox_not_found: the sandbox already does not exist", async () => {
    state.binding?.auth.destroySandbox.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxDestroy(DESTROYED_SANDBOX), {
      wrapper,
    });

    let gone: boolean | null = null;
    await act(async () => {
      gone = await result.current.mutateAsync();
    });
    expect(gone).toBe(true);
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("fails and toasts on any other refusal, refreshing nothing", async () => {
    state.binding?.auth.destroySandbox.mockResolvedValue(
      refusal(409, "sandbox_transition_conflict"),
    );
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxDestroy(DESTROYED_SANDBOX), {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync().catch(() => undefined);
    });

    await waitFor(() => {
      expect(state.toastFromAuthError).toHaveBeenCalledTimes(1);
    });
    expect(state.toastFromAuthError.mock.calls[0][1]).toBe(
      "Couldn't destroy the sandbox.",
    );
    expect(invalidate).not.toHaveBeenCalled();
    expect(state.binding?.directory.refresh).not.toHaveBeenCalled();
  });
});

// Settling under another account. A create, destroy or verb can outlive a
// sign-out and a sign-in as someone else; its outcome is then the first
// account's, so the second sees no toast and none of its caches move.
//
// The create hook re-keys on the account, which resets its observer, so these
// cases wait on the mutation cache (a mutation reaches `success` / `error`
// only after its `onSuccess` / `onError` / `onSettled` have run) rather than
// on `result.current`.

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function signInAs(userId: string | null): void {
  act(() => {
    useAuthStore.setState(
      userId === null
        ? { status: "signed-out", contextMetadata: null }
        : {
            status: "signed-in",
            contextMetadata: { userId, username: userId },
          },
    );
  });
}

async function mutationEnded(queryClient: QueryClient): Promise<void> {
  await waitFor(() => {
    const statuses = queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.status);
    expect(statuses).toHaveLength(1);
    expect(["success", "error"]).toContain(statuses[0]);
  });
}

describe("settling under another account", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
    state.toastSuccess.mockClear();
  });
  afterEach(() => {
    cleanup();
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
  });

  function expectNothingMoved(
    invalidate: Mock<QueryClient["invalidateQueries"]>,
  ) {
    expect(state.toastSuccess).not.toHaveBeenCalled();
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
    expect(state.binding?.directory.refresh).not.toHaveBeenCalled();
    expect(state.requestFleetRefresh).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  }

  describe("useSandboxDestroy", () => {
    function startDestroy() {
      signInAs("user-a");
      const { queryClient, invalidate, wrapper } = setup();
      const pending = deferred<{ kind: "ok"; settled: boolean }>();
      state.binding?.auth.destroySandbox.mockImplementation(
        () => pending.promise,
      );
      const view = renderHook(() => useSandboxDestroy(DESTROYED_SANDBOX), {
        wrapper,
      });
      act(() => {
        view.result.current.mutate();
      });
      return { queryClient, invalidate, pending };
    }

    it("does not refresh the directory, the fleet or the registered hosts when a destroy started as A succeeds under B", async () => {
      const { queryClient, invalidate, pending } = startDestroy();
      await waitFor(() => {
        expect(state.binding?.auth.destroySandbox).toHaveBeenCalledTimes(1);
      });

      signInAs("user-b");
      pending.resolve({ kind: "ok", settled: true });
      await mutationEnded(queryClient);

      expectNothingMoved(invalidate);
    });

    it("toasts no error when a destroy started as A fails under B", async () => {
      const { queryClient, invalidate, pending } = startDestroy();
      await waitFor(() => {
        expect(state.binding?.auth.destroySandbox).toHaveBeenCalledTimes(1);
      });

      signInAs("user-b");
      pending.reject(new Error("the transport threw"));
      await mutationEnded(queryClient);

      expectNothingMoved(invalidate);
    });

    it("runs no per-call onSuccess when a destroy started as A succeeds under B", async () => {
      signInAs("user-a");
      const { queryClient, wrapper } = setup();
      const pending = deferred<{ kind: "ok"; settled: boolean }>();
      state.binding?.auth.destroySandbox.mockImplementation(
        () => pending.promise,
      );
      const view = renderHook(() => useSandboxDestroy(DESTROYED_SANDBOX), {
        wrapper,
      });
      const onSuccess = vi.fn<(settled: boolean) => void>();
      act(() => {
        view.result.current.mutate(undefined, { onSuccess });
      });
      await waitFor(() => {
        expect(state.binding?.auth.destroySandbox).toHaveBeenCalledTimes(1);
      });

      signInAs("user-b");
      pending.resolve({ kind: "ok", settled: true });
      await mutationEnded(queryClient);

      expect(onSuccess).not.toHaveBeenCalled();
    });

    it("control: with the same account throughout, a failed destroy toasts once", async () => {
      const { queryClient, pending } = startDestroy();
      await waitFor(() => {
        expect(state.binding?.auth.destroySandbox).toHaveBeenCalledTimes(1);
      });

      pending.reject(new Error("the transport threw"));
      await mutationEnded(queryClient);

      expect(state.toastFromAuthError).toHaveBeenCalledTimes(1);
      expect(state.toastFromAuthError.mock.lastCall?.[1]).toBe(
        "Couldn't destroy the sandbox.",
      );
    });
  });

  describe("useSandboxVerb", () => {
    function startVerb() {
      signInAs("user-a");
      const { queryClient, invalidate, wrapper } = setup();
      const pending = deferred<{
        kind: "ok";
        settled: boolean;
        state: HostSandboxState | null;
      }>();
      state.binding?.auth.runSandboxVerb.mockImplementation(
        () => pending.promise,
      );
      const view = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });
      act(() => {
        view.result.current.mutate("suspend");
      });
      return { queryClient, invalidate, pending };
    }

    it("toasts nothing and refreshes nothing when a suspend started as A fails under B", async () => {
      const { queryClient, invalidate, pending } = startVerb();
      await waitFor(() => {
        expect(state.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      });

      signInAs("user-b");
      pending.reject(new Error("the transport threw"));
      await mutationEnded(queryClient);

      expectNothingMoved(invalidate);
    });

    it("refreshes nothing when a suspend started as A succeeds under B", async () => {
      const { queryClient, invalidate, pending } = startVerb();
      await waitFor(() => {
        expect(state.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      });

      signInAs("user-b");
      pending.resolve({ kind: "ok", settled: true, state: "suspended" });
      await mutationEnded(queryClient);

      expectNothingMoved(invalidate);
    });

    it("runs no per-call onSuccess when a suspend started as A succeeds under B", async () => {
      signInAs("user-a");
      const { queryClient, wrapper } = setup();
      const pending = deferred<{
        kind: "ok";
        settled: boolean;
        state: HostSandboxState | null;
      }>();
      state.binding?.auth.runSandboxVerb.mockImplementation(
        () => pending.promise,
      );
      const view = renderHook(() => useSandboxVerb("sbx_1"), { wrapper });
      const onSuccess = vi.fn<(outcome: SandboxVerbOutcome) => void>();
      act(() => {
        view.result.current.mutate("suspend", { onSuccess });
      });
      await waitFor(() => {
        expect(state.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      });

      signInAs("user-b");
      pending.resolve({ kind: "ok", settled: true, state: "suspended" });
      await mutationEnded(queryClient);

      expect(onSuccess).not.toHaveBeenCalled();
    });

    it("control: with the same account throughout, a failed suspend remains inline and still runs the settled invalidations", async () => {
      const { queryClient, invalidate, pending } = startVerb();
      await waitFor(() => {
        expect(state.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      });

      pending.reject(new Error("the transport threw"));
      await mutationEnded(queryClient);

      expect(state.toastFromAuthError).not.toHaveBeenCalled();
      expect(state.binding?.directory.refresh).toHaveBeenCalledTimes(1);
      expect(state.requestFleetRefresh).toHaveBeenCalledTimes(1);
      expect(invalidatedKeys(invalidate)).toEqual([
        REGISTERED_HOSTS_KEY,
        COSTS_KEY,
      ]);
    });
  });
});

describe("useSandboxDestroyBatch under another account", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.requestFleetRefresh.mockClear();
    state.toastFromAuthError.mockClear();
  });
  afterEach(() => {
    cleanup();
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
  });

  it("destroys nothing once the account that confirmed the batch is gone", async () => {
    signInAs("user-a");
    state.binding?.auth.listSandboxes.mockImplementation(() => {
      // Another account signs in while the batch reads the list.
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
      return Promise.resolve({
        kind: "ok",
        response: {
          sandboxes: [
            sandboxSummaryFixture({
              id: "sbx_1",
              burst: true,
              state: "suspended",
            }),
          ],
        },
      });
    });
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useSandboxDestroyBatch(), { wrapper });

    await act(async () => {
      await result.current
        .mutateAsync({
          targets: [
            {
              sandboxId: "sbx_1",
              hostId: "host-sbx_1",
              name: "one",
              guard: "idle",
            },
          ],
          startedBy: "user-a",
        })
        .catch(() => undefined);
    });

    expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
    expect(state.toastFromAuthError).not.toHaveBeenCalled();
    expect(state.binding?.directory.refresh).not.toHaveBeenCalled();
    expect(state.requestFleetRefresh).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("reads and destroys nothing when the account changes between the confirm and the batch's start", async () => {
    // A confirmed the batch; B is signed in by the time it runs.
    signInAs("user-b");
    const { wrapper } = setup();
    const { result } = renderHook(() => useSandboxDestroyBatch(), { wrapper });

    await act(async () => {
      await result.current
        .mutateAsync({
          targets: [
            {
              sandboxId: "sbx_1",
              hostId: "host-sbx_1",
              name: "one",
              guard: "idle",
            },
          ],
          startedBy: "user-a",
        })
        .catch(() => undefined);
    });

    expect(state.binding?.auth.listSandboxes).not.toHaveBeenCalled();
    expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });
});

describe("a destroy records its host as ended", () => {
  const VIEWER = { userId: "user-a", displayName: null };
  const retrySession = vi.fn();
  let queryClient: QueryClient;
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 60_000, retry: false } },
    });
    state.binding = createFakeSandboxBinding();
    useEndedSandboxHostsStore.setState({ byHostId: {} });
    signInAs("user-a");
  });
  afterEach(() => {
    cleanup();
    queryClient.clear();
    retrySession.mockClear();
    vi.useRealTimers();
    signInAs(null);
  });

  beforeEach(() => {
    forgetEndedSandboxes();
    recordListedSandboxStates([
      sandboxSummaryFixture({ state: "released", environmentId: "team-1" }),
    ]);
  });
  afterEach(() => {
    forgetEndedSandboxes();
    forgetListedSandboxStates();
  });
  function renderDestroy() {
    return renderHook(() => useSandboxDestroy(DESTROYED_SANDBOX), { wrapper });
  }

  function renderRevokedTaskAndChat() {
    return render(
      <EpicSessionPresentationContext.Provider
        value={{
          kind: "ready",
          targetHostId: DESTROYED_SANDBOX.hostId,
          originalHostId: DESTROYED_SANDBOX.hostId,
          retry: retrySession,
          openOnOriginalHost: vi.fn(),
        }}
      >
        <SnapshotErrorBanner
          className={undefined}
          error={{
            code: "UNAUTHORIZED",
            hostAccessRevoked: true,
            upgradeGuidance: null,
            message: "This computer couldn't verify your sign-in. Try again.",
          }}
        />
        <ChatSandboxDestroyedLine hostId="host-sbx-1" />
      </EpicSessionPresentationContext.Provider>,
      { wrapper },
    );
  }

  it("keeps Retry and the chat while a released pod's destroy is pending, until success", async () => {
    const pending = deferred<{ kind: "ok"; settled: boolean }>();
    state.binding?.auth.destroySandbox.mockImplementation(
      () => pending.promise,
    );
    const view = renderDestroy();
    const current = renderRevokedTaskAndChat();
    act(() => view.result.current.mutate());
    await waitFor(() =>
      expect(state.binding?.auth.destroySandbox).toHaveBeenCalledTimes(1),
    );
    expect(current.queryByTestId("snapshot-error-retry")).not.toBeNull();
    expect(current.queryByTestId("chat-sandbox-destroyed")).toBeNull();
    await act(async () => {
      pending.resolve({ kind: "ok", settled: true });
      await pending.promise;
    });
    await waitFor(() =>
      expect(current.getByRole("status").textContent).toContain(
        "build-box was destroyed by you",
      ),
    );
    expect(current.getByTestId("chat-sandbox-destroyed").textContent).toContain(
      "build-box was destroyed by you",
    );
    expect(current.queryByTestId("snapshot-error-retry")).toBeNull();
  });

  it("confirms an accepted Destroy by id after the sandbox leaves the list", async () => {
    if (state.binding === null) throw new Error("expected a signed-in binding");
    const { auth } = state.binding;
    const list = sandboxListQueryOptions(auth, VIEWER.userId, true);
    const row = sandboxSummaryFixture({ environmentId: "team-1" });
    listRows([row]);
    await queryClient.fetchQuery(list);
    auth.destroySandbox.mockResolvedValue({
      kind: "ok",
      settled: false,
      sandbox: {
        ...row,
        state: "destroying",
        operation: sandboxOperationFixture({ actor: VIEWER }),
      },
    });
    const view = renderDestroy();
    await act(async () => {
      await view.result.current.mutateAsync();
    });
    listRows([]);
    await queryClient.fetchQuery({ ...list, staleTime: 0 });
    const end = deferred<{ kind: "ok"; sandbox: SandboxSummary }>();
    const staged = sandboxQueryKeys.row(auth, VIEWER.userId, row.id);
    const delivery = { kind: "row", row, sentAt: 1, sequence: 1 };
    queryClient.setQueryData(staged, delivery);
    auth.getSandbox.mockReturnValue(end.promise);
    const current = renderRevokedTaskAndChat();
    expect(current.queryByTestId("snapshot-error-retry")).not.toBeNull();
    expect(current.queryByTestId("chat-sandbox-destroyed")).toBeNull();
    await act(async () => {
      await queryClient.fetchQuery({ ...list, staleTime: 0 });
      end.resolve({
        kind: "ok",
        sandbox: {
          ...row,
          state: "destroyed",
          destroyedAt: at,
          operation: sandboxOperationFixture({
            state: "destroyed",
            at,
            actor: VIEWER,
          }),
        },
      });
      await end.promise;
    });
    const line = "build-box was destroyed by you at 03:57.";
    expect((await current.findByRole("status")).textContent).toBe(line);
    expect(current.getByTestId("chat-sandbox-destroyed").textContent).toBe(
      line,
    );
    expect(current.queryByTestId("snapshot-error-retry")).toBeNull();
    expect(auth.getSandbox).toHaveBeenCalledExactlyOnceWith(row.id);
    expect(queryClient.getQueryData(staged)).toBe(delivery);
    fireEvent.click(current.getByRole("button", { name: "Retry" }));
    expect(retrySession).toHaveBeenCalledOnce();
  });

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("checks a destroying answer with no earlier list but never checks a normal sign-in failure", async () => {
    signInAs(null);
    signInAs(VIEWER.userId);
    const row = sandboxSummaryFixture({ state: "destroying" });
    state.binding?.auth.destroySandbox.mockResolvedValue({
      kind: "ok",
      settled: false,
      sandbox: row,
    });
    const destroy = renderDestroy();
    await act(async () => {
      await destroy.result.current.mutateAsync();
    });
    const failure = render(
      <SnapshotErrorBanner
        className={undefined}
        error={{
          code: "UNAUTHORIZED",
          upgradeGuidance: null,
          message: "Sign-in failed",
        }}
      />,
      { wrapper },
    );
    expect(failure.getByText("Sign-in failed")).toBeTruthy();
    expect(state.binding?.auth.getSandbox).not.toHaveBeenCalled();
    failure.unmount();
    state.binding?.auth.getSandbox.mockResolvedValue({
      kind: "ok",
      sandbox: { ...row, state: "destroyed" },
    });
    const current = renderRevokedTaskAndChat();
    expect(
      (await current.findByTestId("chat-sandbox-destroyed")).textContent,
    ).toBe("This sandbox was destroyed.");
  });

  it("follows an external destroy through a stale read and a long teardown only while mounted", async () => {
    vi.useFakeTimers();
    const get = state.binding?.auth.getSandbox;
    if (!get) throw new Error("expected a signed-in binding");
    recordListedSandboxStates([]);
    get
      .mockResolvedValueOnce({ kind: "network-error", detail: "offline" })
      .mockResolvedValueOnce({
        kind: "ok",
        sandbox: sandboxSummaryFixture({ state: "awake" }),
      })
      .mockResolvedValue({
        kind: "ok",
        sandbox: sandboxSummaryFixture({ state: "destroying" }),
      });
    const first = renderRevokedTaskAndChat();
    await advance(20_000);
    expect(get).toHaveBeenCalledTimes(3);
    get.mockResolvedValueOnce({ kind: "network-error", detail: "timeout" });
    await advance(60_000);
    expect(get).toHaveBeenCalledTimes(15);
    expect(first.getByTestId("snapshot-error-retry")).toBeTruthy();
    first.unmount();
    await advance(30_000);
    expect(get).toHaveBeenCalledTimes(15);
    const shown = renderRevokedTaskAndChat();
    await advance(0);
    get.mockResolvedValue({
      kind: "ok",
      sandbox: sandboxSummaryFixture({ state: "destroyed" }),
    });
    await advance(5_000);
    expect(shown.getByTestId("chat-sandbox-destroyed").textContent).toBe(
      "This sandbox was destroyed.",
    );
    await advance(30_000);
    expect(get).toHaveBeenCalledTimes(17);
  });

  it.each(["refused", "other host", "other sandbox"])(
    "keeps checking a destroying sandbox after an inconclusive answer (%s)",
    async (answer) => {
      vi.useFakeTimers();
      const get = state.binding?.auth.getSandbox;
      if (!get) throw new Error("expected a signed-in binding");
      const row = sandboxSummaryFixture({ state: "destroying" });
      get
        .mockResolvedValueOnce({ kind: "ok", sandbox: row })
        .mockResolvedValueOnce(
          answer === "refused"
            ? refusal(404, "sandbox_not_found")
            : {
                kind: "ok",
                sandbox: {
                  ...row,
                  state: "destroyed",
                  ...(answer === "other host"
                    ? { hostId: "host-other" }
                    : { id: "sbx_other" }),
                },
              },
        )
        .mockResolvedValueOnce({
          kind: "ok",
          sandbox: { ...row, state: "destroyed" },
        });
      const current = renderRevokedTaskAndChat();
      await advance(5_000);
      expect(current.queryByTestId("chat-sandbox-destroyed")).toBeNull();
      await advance(5_000);
      expect(current.getByTestId("chat-sandbox-destroyed").textContent).toBe(
        "This sandbox was destroyed.",
      );
    },
  );

  it("restarts a spent read on Retry without a list fallback", async () => {
    vi.useFakeTimers();
    const auth = state.binding?.auth;
    if (!auth) throw new Error("expected a signed-in binding");
    auth.getSandbox.mockRejectedValue(new Error("network down"));
    const current = renderRevokedTaskAndChat();
    await advance(60_000);
    expect(auth.getSandbox).toHaveBeenCalledTimes(3);
    expect(auth.listSandboxes).not.toHaveBeenCalled();
    auth.getSandbox.mockResolvedValue({
      kind: "ok",
      sandbox: sandboxSummaryFixture({ state: "destroyed" }),
    });
    fireEvent.click(current.getByTestId("snapshot-error-retry"));
    await advance(0);
    expect(current.getByTestId("chat-sandbox-destroyed")).toBeTruthy();
  });

  it.each(["other host", "other sandbox", "other account", "lost access"])(
    "keeps Retry when the answer is for %s",
    async (reason) => {
      vi.useFakeTimers();
      const get = state.binding?.auth.getSandbox;
      if (!get) throw new Error("expected a signed-in binding");
      get.mockResolvedValue(
        reason === "lost access"
          ? refusal(404, "sandbox_not_found")
          : {
              kind: "ok",
              sandbox: sandboxSummaryFixture({
                state: "destroyed",
                ...(reason === "other host" ? { hostId: "host-other" } : {}),
                ...(reason === "other sandbox" ? { id: "sbx_other" } : {}),
              }),
            },
      );
      const current = renderRevokedTaskAndChat();
      if (reason === "other account") signInAs("user-b");
      await advance(60_000);
      expect(get).toHaveBeenCalledOnce();
      expect(current.queryByTestId("chat-sandbox-destroyed")).toBeNull();
      expect(current.getByTestId("snapshot-error-retry")).toBeTruthy();
    },
  );

  it("keeps Retry without a destroyed line on a 404 when access to a team pod was lost", async () => {
    state.binding?.auth.destroySandbox.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    const view = renderDestroy();
    await act(async () => {
      await view.result.current.mutateAsync();
    });
    const current = renderRevokedTaskAndChat();
    expect(current.queryByTestId("snapshot-error-retry")).not.toBeNull();
    expect(current.queryByTestId("chat-sandbox-destroyed")).toBeNull();

    // The stale team row was already destroyed by another member.
    act(() =>
      recordEndedSandboxes([
        {
          hostId: "host-sbx-1",
          sandboxEnd: {
            state: "destroyed",
            actor: "Priya",
            cause: "verb",
            destroyedAt: 1798430460000,
            idleMinutes: null,
          },
        },
      ]),
    );
    expect(current.getByRole("status").textContent).toContain(
      "destroyed by Priya",
    );
    expect(current.getByTestId("chat-sandbox-destroyed").textContent).toBe(
      current.getByRole("status").textContent,
    );
  });

  const at = new Date(2026, 11, 28, 3, 57).getTime();
  const confirmations = (
    ["list", "success", "list first", "success first"] as const
  ).flatMap((source) =>
    (["you", "Priya", null] as const).flatMap((actor) =>
      [false, true].map((failed) => ({ source, actor, failed })),
    ),
  );
  it.each(confirmations)(
    "attributes a confirmed end to $actor from $source with an earlier failed press: $failed",
    async ({ source, actor, failed }) => {
      const view = renderDestroy();
      const current = renderRevokedTaskAndChat();
      const send = async () => {
        await act(async () => {
          await view.result.current.mutateAsync();
        });
      };
      if (failed) {
        state.binding?.auth.destroySandbox.mockResolvedValueOnce(
          refusal(404, "sandbox_not_found"),
        );
        await send();
        expect(current.queryByTestId("snapshot-error-retry")).not.toBeNull();
        expect(current.queryByTestId("chat-sandbox-destroyed")).toBeNull();
      }
      const list = () =>
        act(() => {
          recordEndedSandboxes([
            {
              hostId: "host-sbx-1",
              label: "build-box",
              sandboxEnd: {
                state: "destroyed",
                actor,
                cause: "verb",
                destroyedAt: at,
                idleMinutes: null,
              },
            },
          ]);
        });
      if (source === "list" || source === "list first") list();
      if (source !== "list") {
        const members = {
          you: VIEWER,
          Priya: { userId: "user-b", displayName: "Priya" },
        };
        state.binding?.auth.destroySandbox.mockResolvedValueOnce({
          kind: "ok",
          settled: true,
          sandbox: sandboxSummaryFixture({
            displayName: "build-box",
            state: "destroyed",
            operation: sandboxOperationFixture({
              state: "destroyed",
              at,
              actor: actor === null ? null : members[actor],
            }),
          }),
        });
        await send();
      }
      if (source === "success first") list();
      const line =
        actor === null
          ? "This sandbox was destroyed."
          : `build-box was destroyed by ${actor} at 03:57.`;
      expect(current.getByRole("status").textContent).toBe(line);
      expect(current.getByTestId("chat-sandbox-destroyed").textContent).toBe(
        line,
      );
    },
  );

  it("records the viewer's destroy before the request resolves", async () => {
    const pending = deferred<{ kind: "ok"; settled: boolean }>();
    state.binding?.auth.destroySandbox.mockImplementation(
      () => pending.promise,
    );
    const view = renderDestroy();

    act(() => {
      view.result.current.mutate();
    });

    await waitFor(() => {
      expect(state.binding?.auth.destroySandbox).toHaveBeenCalledTimes(1);
    });
    expect(endedSandboxHost("host-sbx-1")).toMatchObject({
      name: "build-box",
      actor: VIEWER,
    });
    await act(async () => {
      pending.resolve({ kind: "ok", settled: true });
      await pending.promise;
    });
  });

  it("keeps the record on 200 and on a 404 sandbox_not_found", async () => {
    const view = renderDestroy();
    await act(async () => {
      await view.result.current.mutateAsync();
    });
    expect(endedSandboxHost("host-sbx-1")).not.toBeNull();

    useEndedSandboxHostsStore.setState({ byHostId: {} });
    state.binding?.auth.destroySandbox.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    await act(async () => {
      await view.result.current.mutateAsync();
    });
    expect(endedSandboxHost("host-sbx-1")).not.toBeNull();
  });

  it("forgets the record when the destroy is refused or never answered", async () => {
    const view = renderDestroy();
    state.binding?.auth.destroySandbox.mockResolvedValue(
      refusal(409, "sandbox_transition_conflict"),
    );
    await act(async () => {
      await view.result.current.mutateAsync().catch(() => undefined);
    });
    expect(endedSandboxHost("host-sbx-1")).toBeNull();

    state.binding?.auth.destroySandbox.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    await act(async () => {
      await view.result.current.mutateAsync().catch(() => undefined);
    });
    expect(endedSandboxHost("host-sbx-1")).toBeNull();
  });

  describe("the batch, per row", () => {
    const idle = (id: string, hostId: string) =>
      sandboxSummaryFixture({
        id,
        hostId,
        displayName: `name-${id}`,
        burst: true,
        state: "suspended",
      });

    it("counts a target the list no longer has as destroyed, sending and recording nothing, but skips one now an Automations host", async () => {
      state.binding?.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [
            { ...idle("sbx_2", "host-2"), kind: "automation" as const },
          ],
        },
      });
      const { wrapper } = setup();
      const { result } = renderHook(() => useSandboxDestroyBatch(), {
        wrapper,
      });

      let outcomes: readonly SandboxBatchOutcome[] = [];
      await act(async () => {
        const results = await result.current.mutateAsync({
          targets: [batchTarget("sbx_1", "idle"), batchTarget("sbx_2", "idle")],
          startedBy: "user-a",
        });
        outcomes = results.map((entry) => entry.outcome);
      });

      expect(outcomes).toEqual([
        { kind: "destroyed" },
        {
          kind: "skipped",
          message: "no longer available to destroy, left as it is",
        },
      ]);
      expect(state.binding?.auth.destroySandbox).not.toHaveBeenCalled();
      expect(useEndedSandboxHostsStore.getState().byHostId).toEqual({});
    });

    it("records a row it destroys, forgets one refused, and records none it skips", async () => {
      state.binding?.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [
            idle("sbx_1", "host-1"),
            idle("sbx_2", "host-2"),
            sandboxSummaryFixture({
              id: "sbx_3",
              hostId: "host-3",
              burst: true,
              state: "awake",
            }),
          ],
        },
      });
      state.binding?.auth.destroySandbox
        .mockResolvedValueOnce({ kind: "ok", settled: true })
        .mockResolvedValueOnce(refusal(409, "sandbox_transition_conflict"));
      const { wrapper } = setup();
      const { result } = renderHook(() => useSandboxDestroyBatch(), {
        wrapper,
      });

      await act(async () => {
        await result.current.mutateAsync({
          targets: [
            {
              sandboxId: "sbx_1",
              hostId: "host-sbx_1",
              name: "one",
              guard: "idle",
            },
            {
              sandboxId: "sbx_2",
              hostId: "host-sbx_2",
              name: "two",
              guard: "idle",
            },
            {
              sandboxId: "sbx_3",
              hostId: "host-sbx_3",
              name: "three",
              guard: "idle",
            },
          ],
          startedBy: "user-a",
        });
      });

      expect(endedSandboxHost("host-1")).toMatchObject({
        name: "name-sbx_1",
        actor: VIEWER,
      });
      expect(endedSandboxHost("host-2")).toBeNull();
      expect(endedSandboxHost("host-3")).toBeNull();
    });
  });
});
