// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  SANDBOX_HOST,
  answerHost,
  createChatCalls,
  deferred,
  main,
  markedRuns,
  mocks,
  mount,
  reloadFromMain,
  seedMarkedClaim,
  seedMarkedFirstPress,
  servedPending,
  servedRetryRequestId,
  servedStage,
  subsequencePrefix,
  syncCount,
  syncKinds,
  untilBoundaryPassed,
  type MarkedRow,
  toast,
  waitForCreateChats,
  writesTo,
  MESSAGE_CONTENT,
} from "./marked-pending-send-harness";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  revokeDispatchRetry,
  dispatchRetryAccepted,
  requestPendingDispatchRetry,
} from "@/lib/sandboxes/pending-stage-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  RETRY_GAP_CASES,
  RETRY_ACCEPTANCE_CASES,
  RETRY_LAUNCH_CASES,
  RETRY_LAUNCH_BUDGET_MS,
  advanceClock,
  listedQueueRow,
  launchRow,
  failScopedList,
  mountStripWithoutDriver,
  publishScopedRows,
  publishAtRetryAcknowledgement,
  trackScopedCacheSubscriptions,
  RETRY_LEARNS_WAKE_CASES,
  remountOnScopedList,
  answerScopedSandboxRows,
  sandboxListState,
  userSignedIn,
} from "./pending-sandbox-send-fixture";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  SANDBOX_START_SLOT_UNAVAILABLE,
} from "@traycer/protocol/host/sandbox-control";
import {
  type SandboxWakeOutcome,
  sandboxWakeCapacityRefusalMessage,
} from "@traycer-clients/shared/host-client/sandbox-control";

/** The claim as main served it, its status the one thing that moved. */
function recordedUncertain(
  before: Record<string, unknown> | null,
): Record<string, unknown> {
  if (
    before === null ||
    typeof before.dispatch !== "object" ||
    before.dispatch === null
  )
    throw new Error("the row held no claim before the old wake settled");
  return { ...before, dispatch: { ...before.dispatch, status: "uncertain" } };
}

describe("a marked claim whose sandbox rests, woken by the person's Retry", () => {
  it("records the rest as uncertain once, then wakes, sends once and records the receipt", async () => {
    const row = await seedMarkedClaim("sending", false);
    const awake = mocks.sandboxes;
    mocks.sandboxes = awake.map((sandbox) => ({
      ...sandbox,
      state: "stopped" as const,
    }));
    mocks.wake.mockImplementation(() => {
      mocks.sandboxes = awake;
      answerHost(SANDBOX_HOST, CODEX_READY);
      return Promise.resolve({ kind: "awake" });
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    expect(syncCount("uncertain-driver")).toBe(1);
    expect(createChatCalls()).toEqual([]);

    await untilBoundaryPassed(row);
    fireEvent.click(retry);

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    await Promise.all(markedRuns());
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    expect(
      subsequencePrefix(syncKinds(), [
        "uncertain-driver",
        "retry-driver",
        "observe-driver",
        "record-driver-receipt",
      ]),
    ).toEqual([
      "uncertain-driver",
      "retry-driver",
      "observe-driver",
      "record-driver-receipt",
    ]);
    // While the wake runs no uncertainty is recorded again.
    expect(syncCount("uncertain-driver")).toBe(1);
    expect(createChatCalls()).toHaveLength(1);
    expect(writesTo(row.pendingKey)).toEqual([]);
    expect(main.raw(row.pendingKey)).not.toBeNull();
  });

  it("records a refused wake with its code, and a later Retry wakes, sends once and records the receipt", async () => {
    const row = await seedMarkedClaim("sending", false);
    const awake = mocks.sandboxes;
    mocks.sandboxes = awake.map((sandbox) => ({
      ...sandbox,
      state: "stopped" as const,
      failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
    }));
    mocks.wake.mockResolvedValue({
      kind: "failed",
      detail: "no room",
      failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await untilBoundaryPassed(row);
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitFor(() => {
      expect(syncCount("wake-failed-driver")).toBe(1);
    });
    const line = await screen.findByTestId("pending-sandbox-dispatch");
    await waitFor(() => {
      expect(
        within(line).getByText(
          sandboxWakeCapacityRefusalMessage(SANDBOX_START_SLOT_UNAVAILABLE) ??
            "",
        ),
      ).toBeDefined();
    });
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "sending", blocker: "wake" },
    });
    expect(createChatCalls()).toEqual([]);

    mocks.wake.mockImplementation(() => {
      mocks.sandboxes = awake;
      answerHost(SANDBOX_HOST, CODEX_READY);
      return Promise.resolve({ kind: "awake" });
    });
    await untilBoundaryPassed(row);
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    await Promise.all(markedRuns());
    expect(syncCount("retry-driver")).toBe(2);
    expect(mocks.wake).toHaveBeenCalledTimes(2);
    expect(createChatCalls()).toHaveLength(1);
    expect(writesTo(row.pendingKey)).toEqual([]);
  });

  it("holds a persisted marked Retry on bare Awake until a new press after restart", async () => {
    const row = await seedMarkedClaim("sending", true);
    mocks.issueRows = mocks.sandboxes;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    expect(createChatCalls()).toEqual([]);
    expect(servedPending(row)).toMatchObject({
      dispatch: {
        status: "uncertain",
        input: { initialMessage: { content: MESSAGE_CONTENT } },
      },
    });
    await untilBoundaryPassed(row);
    fireEvent.click(retry);
    await waitForCreateChats(1);
    await Promise.all(markedRuns());
    expect(createChatCalls()[0]?.input.chatId).toBe(row.chatId);
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  const operationA = "550e8400-e29b-41d4-a716-446655440001";
  const operationB = "550e8400-e29b-41d4-a716-446655440002";

  async function startMarkedWake() {
    const row = await seedMarkedClaim("sending", false);
    const awake = mocks.sandboxes[0];
    mocks.sandboxes = [
      { ...awake, state: "stopped", capacityWaitSupported: true },
    ];
    answerHost(SANDBOX_HOST, CODEX_READY);
    const wake = deferred<SandboxWakeOutcome | null>();
    mocks.wake.mockReturnValue(wake.promise);
    const view = mount();
    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    await untilBoundaryPassed(row);
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.wake).toHaveBeenCalledTimes(1));
    expect(createChatCalls()).toEqual([]);
    return { row, awake, wake, view };
  }

  it.each(["awake-b-first", "queued-b-first"] as const)(
    "keeps the marked create held when wake B replaces wake A (%s), including across a remount",
    async (order) => {
      const { row, awake, wake, view } = await startMarkedWake();
      if (order === "queued-b-first") {
        mocks.sandboxes = [
          {
            ...awake,
            state: "resuming",
            wakeOperationId: operationB,
            capacityWaitSupported: true,
            capacityWait: { operationId: operationB, since: Date.now() },
          },
        ];
        answerHost(SANDBOX_HOST, CODEX_READY);
        expect(createChatCalls()).toEqual([]);
      }
      mocks.sandboxes = [
        { ...awake, state: "awake", wakeOperationId: operationB },
      ];
      act(() => {
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      expect(createChatCalls()).toEqual([]);
      view.unmount();
      await reloadFromMain();
      mount();
      expect(createChatCalls()).toEqual([]);
      const before = servedPending(row);
      await act(async () => {
        wake.resolve({ kind: "failed", detail: "wake A was superseded" });
        await wake.promise;
      });
      await Promise.all(markedRuns());
      expect(mocks.wake).toHaveBeenCalledTimes(1);
      expect(createChatCalls()).toEqual([]);
      // The original window lost its reservation, so the new owner holds the claim.
      expect(servedPending(row)).toMatchObject({
        dispatch: {
          status: "uncertain",
          input: { initialMessage: { content: MESSAGE_CONTENT } },
        },
      });
      expect(writesTo(row.pendingKey)).toEqual([]);
      // Only the claim's status moved: its observation boundary is main's.
      expect(servedPending(row)).toEqual(recordedUncertain(before));
    },
  );

  it.each(["awake-b-first", "queued-b-first"] as const)(
    "leaves main's record unchanged when the wake A of a retired sign-in settles after wake B replaced it (%s)",
    async (order) => {
      const { row, awake, wake, view } = await startMarkedWake();
      if (order === "queued-b-first") {
        mocks.sandboxes = [
          {
            ...awake,
            state: "resuming",
            wakeOperationId: operationB,
            capacityWaitSupported: true,
            capacityWait: { operationId: operationB, since: Date.now() },
          },
        ];
        answerHost(SANDBOX_HOST, CODEX_READY);
      }
      mocks.sandboxes = [
        { ...awake, state: "awake", wakeOperationId: operationB },
      ];
      act(() => {
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      view.unmount();
      act(() => {
        useAuthStore.getState().setSignedOut();
        userSignedIn();
      });
      await reloadFromMain();
      mount();
      // The retired sign-in's wake can no longer answer for the claim, so the
      // new window's own uncertainty is the last write.
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: { status: "uncertain" },
        });
      });
      const afterRemount = main.raw(row.pendingKey);
      await act(async () => {
        wake.resolve({ kind: "failed", detail: "wake A was superseded" });
        await wake.promise;
      });
      await Promise.all(markedRuns());
      expect(main.raw(row.pendingKey)).toBe(afterRemount);
      expect(mocks.wake).toHaveBeenCalledTimes(1);
      expect(createChatCalls()).toEqual([]);
    },
  );

  it.each([false, true])(
    "checks the marked wake again at issue (replaced at issue: %s)",
    async (replaced) => {
      const { row, awake, wake, view } = await startMarkedWake();
      mocks.sandboxes = [
        { ...awake, state: "awake", wakeOperationId: operationA },
      ];
      mocks.issueRows = [
        {
          ...awake,
          state: "awake",
          wakeOperationId: replaced ? operationB : operationA,
        },
      ];
      view.unmount();
      await reloadFromMain();
      mount();
      act(() => {
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      expect(createChatCalls()).toEqual([]);
      await act(async () => {
        wake.resolve({ kind: "awake", wakeOperationId: operationA });
        await wake.promise;
      });
      await Promise.all(markedRuns());
      if (replaced) {
        expect(createChatCalls()).toEqual([]);
        expect(servedPending(row)).toMatchObject({
          dispatch: {
            status: "uncertain",
            input: { initialMessage: { content: MESSAGE_CONTENT } },
          },
        });
      } else {
        await waitForCreateChats(1);
        expect(servedPending(row)).toMatchObject({
          dispatch: null,
          delivery: { chatId: row.chatId },
        });
        expect(createChatCalls()[0]?.input.initialMessage?.content).toEqual(
          MESSAGE_CONTENT,
        );
      }
      expect(mocks.wake).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      order: "replaced before the claim",
      listed: operationB,
      issued: operationB,
      creates: 0,
    },
    {
      order: "replaced at issue",
      listed: operationA,
      issued: operationB,
      creates: 0,
    },
    {
      order: "still current",
      listed: operationA,
      issued: operationA,
      creates: 1,
    },
  ])(
    "writes a first-press marked create only while its staged wake A stays current ($order)",
    async ({ listed, issued, creates }) => {
      const row = await seedMarkedFirstPress(operationA);
      const awake = mocks.sandboxes[0];
      mocks.sandboxes = [{ ...awake, state: "awake", wakeOperationId: listed }];
      mocks.issueRows = [{ ...awake, state: "awake", wakeOperationId: issued }];
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      if (creates === 1) {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        return;
      }
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: { status: "uncertain" },
        });
      });
      await Promise.all(markedRuns());
      expect(createChatCalls()).toEqual([]);
      expect(servedPending(row)).toMatchObject({
        dispatch: {
          input: { initialMessage: { content: MESSAGE_CONTENT } },
        },
      });
      expect(servedStage(row)).toMatchObject({ wakeOperationId: operationA });
    },
  );

  it.each([
    { next: "A cancelled", reload: false },
    { next: "A cancelled, then awake B", reload: false },
    { next: "A cancelled, then awake B", reload: true },
    { next: "awake B", reload: false },
    { next: "awake B", reload: true },
    { next: "awake A", reload: false },
  ] as const)(
    "sends the retried marked claim only when queued wake A reaches Awake ($next, reload: $reload)",
    async ({ next, reload }) => {
      const row = await seedMarkedClaim("uncertain", false);
      const awake = mocks.sandboxes[0];
      const queuedA = {
        ...awake,
        state: "resuming" as const,
        wakeOperationId: operationA,
        capacityWaitSupported: true as const,
        capacityWait: { operationId: operationA, since: Date.now() },
      };
      const cancelledA = {
        ...awake,
        state: "suspended" as const,
        capacityWaitSupported: true as const,
        wakeOperationId: operationA,
        failureCode: SANDBOX_CAPACITY_WAIT_CANCELLED,
      };
      const awakeOf = (wakeOperationId: string) => ({
        ...awake,
        state: "awake" as const,
        wakeOperationId,
      });
      mocks.sandboxes = [queuedA];
      mocks.issueRows = [queuedA];
      answerHost(SANDBOX_HOST, CODEX_READY);
      const view = mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: { status: "uncertain" },
        });
      });
      await untilBoundaryPassed(row);
      fireEvent.click(retry);
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: { status: "sending" },
        });
      });
      expect(syncCount("retry-driver")).toBe(1);
      expect(createChatCalls()).toEqual([]);

      const steps = {
        "A cancelled": [cancelledA],
        "A cancelled, then awake B": [cancelledA, awakeOf(operationB)],
        "awake B": [awakeOf(operationB)],
        "awake A": [awakeOf(operationA)],
      }[next];
      for (const rows of steps) {
        mocks.sandboxes = [rows];
        mocks.issueRows = [rows];
        act(() => {
          answerHost(SANDBOX_HOST, CODEX_READY);
        });
      }
      if (reload) {
        view.unmount();
        await reloadFromMain();
        mount();
      }
      if (next === "awake A") {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.wake).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: {
            status: "uncertain",
            input: { initialMessage: { content: MESSAGE_CONTENT } },
          },
        });
      });
      await Promise.all(markedRuns());
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(writesTo(row.pendingKey)).toEqual([]);
    },
  );

  const unvalidatedQueues = [
    { row: "no outer wake ID", outer: undefined },
    {
      row: "a queue ID that differs from its outer wake ID",
      outer: operationB,
    },
  ] as const;

  function queuedRow(outer: string | undefined) {
    const awake = mocks.sandboxes[0];
    return {
      ...awake,
      state: "resuming" as const,
      capacityWaitSupported: true as const,
      capacityWait: { operationId: operationA, since: Date.now() },
      ...(outer === undefined ? {} : { wakeOperationId: outer }),
    };
  }

  async function retryMarkedOn(
    queued: (typeof mocks.sandboxes)[number],
  ): Promise<MarkedRow> {
    const row = await seedMarkedClaim("uncertain", false);
    mocks.sandboxes = [queued];
    mocks.issueRows = [queued];
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: { status: "uncertain" },
      });
    });
    await untilBoundaryPassed(row);
    fireEvent.click(retry);
    await waitFor(() => expect(syncCount("retry-driver")).toBe(1));
    return row;
  }

  it.each(unvalidatedQueues)(
    "keeps the marked claim uncertain and writes nothing for a listed Retry wake validation of a queue with $row",
    async ({ outer }) => {
      const awake = mocks.sandboxes[0];
      const row = await seedMarkedClaim("uncertain", false);
      const queued = queuedRow(outer);
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      mocks.sandboxes = [queued];
      mocks.issueRows = [queued];
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await untilBoundaryPassed(row);
      fireEvent.click(retry);
      // A malformed queue vetoes the capture: no request, no acknowledgement.
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith("Couldn't retry this message.");
      });
      expect(servedRetryRequestId(row)).toBeNull();
      expect(syncCount("retry-driver")).toBe(0);
      const next = {
        ...awake,
        state: "awake" as const,
        wakeOperationId: operationB,
      };
      answerScopedSandboxRows([next]);
      mocks.sandboxes = [next];
      act(() => {
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: {
            status: "uncertain",
            input: { initialMessage: { content: MESSAGE_CONTENT } },
          },
        });
      });
      await Promise.all(markedRuns());
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(syncCount("retry-driver")).toBe(0);
    },
  );

  it("sends once without any verb for a listed Retry wake validation of a genuine legacy active row that turns bare Awake", async () => {
    const awake = mocks.sandboxes[0];
    const active = { ...awake, state: "resuming" as const };
    const row = await retryMarkedOn(active);
    expect(createChatCalls()).toEqual([]);
    mocks.sandboxes = [awake];
    mocks.issueRows = [awake];
    act(() => {
      answerHost(SANDBOX_HOST, CODEX_READY);
    });
    await waitForCreateChats(1);
    await Promise.all(markedRuns());
    expect(createChatCalls()).toHaveLength(1);
    expect(createChatCalls()[0]?.input.chatId).toBe(row.chatId);
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it.each([
    { variant: "pending", failure: "pending" },
    { variant: "error with rendered data", failure: "error" },
  ] as const)(
    "vetoes a marked Retry before the sandbox list is known ($variant): a toast, no request, and no write even once the list recovers",
    async ({ failure }) => {
      const row = await seedMarkedClaim("uncertain", false);
      const awake = mocks.sandboxes[0];
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      const rested = {
        ...awake,
        state: "suspended" as const,
        capacityWaitSupported: true as const,
      };
      if (failure === "pending") {
        sandboxListState.pending = true;
        mocks.issueRows = null;
      } else {
        mocks.sandboxes = [rested];
        mocks.issueRows = [rested];
      }
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      if (failure === "error") await failScopedList();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await untilBoundaryPassed(row);
      const before = main.raw(row.pendingKey);
      fireEvent.click(retry);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith("Couldn't retry this message.");
      });
      expect(servedRetryRequestId(row)).toBeNull();
      expect(syncCount("retry-driver")).toBe(0);
      expect(main.raw(row.pendingKey)).toBe(before);

      // Recovered: a known Awake row follows, and still nothing is written.
      sandboxListState.pending = false;
      sandboxListState.failed = false;
      const recovered = {
        ...awake,
        state: "awake" as const,
        wakeOperationId: operationB,
      };
      cleanup();
      mocks.sandboxes = [recovered];
      mocks.issueRows = [recovered];
      await reloadFromMain();
      mount();
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: {
            status: "uncertain",
            input: { initialMessage: { content: MESSAGE_CONTENT } },
          },
        });
      });
      await Promise.all(markedRuns());
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.stopSandbox).not.toHaveBeenCalled();
      expect(writesTo(row.pendingKey)).toEqual([]);
    },
  );

  it.each(RETRY_LEARNS_WAKE_CASES)(
    "Retry learns a wake from the listed row and sends only for its own Awake ($variant)",
    async ({ shown, issued, coalesced, partial, remount }) => {
      const row = await seedMarkedClaim("uncertain", false);
      const awake = mocks.sandboxes[0];
      const awakeOf = (which: "A" | "B" | "bare") => ({
        ...awake,
        state: "awake" as const,
        ...(which === "bare"
          ? {}
          : { wakeOperationId: which === "A" ? operationA : operationB }),
      });
      const queued = (id: string) => ({
        ...awake,
        state: "resuming" as const,
        wakeOperationId: id,
        capacityWaitSupported: true as const,
        capacityWait: { operationId: id, since: Date.now() },
      });
      // A supported active row that names its queue but not its wake.
      const partialA = {
        ...awake,
        state: "resuming" as const,
        capacityWaitSupported: true as const,
        capacityWait: { operationId: operationA, since: Date.now() },
      };
      const bare = { ...awake, state: "resuming" as const };
      const show = (rows: Array<typeof awake>) => {
        mocks.sandboxes = rows;
        act(() => {
          answerHost(SANDBOX_HOST, CODEX_READY);
        });
      };
      mocks.sandboxes = [bare];
      mocks.issueRows = [bare];
      answerHost(SANDBOX_HOST, CODEX_READY);
      const view = mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await untilBoundaryPassed(row);
      fireEvent.click(retry);
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: { status: "sending" },
        });
      });
      expect(syncCount("retry-driver")).toBe(1);

      if (coalesced) {
        // Neither queue is rendered: the scoped list moves A to B first.
        act(() => {
          answerScopedSandboxRows([queued(operationA)]);
          answerScopedSandboxRows([queued(operationB)]);
        });
      } else {
        answerScopedSandboxRows([queued(operationA)]);
        show([queued(operationA)]);
        if (partial) {
          answerScopedSandboxRows([partialA]);
          show([partialA]);
        }
      }
      if (remount) view.unmount();
      answerScopedSandboxRows([awakeOf(issued)]);
      if (remount) {
        mocks.sandboxes = [awakeOf(shown)];
        await reloadFromMain();
        mount();
      } else {
        show([awakeOf(shown)]);
      }

      if (shown === "A" && issued === "A" && !partial) {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: {
            status: "uncertain",
            input: { initialMessage: { content: MESSAGE_CONTENT } },
          },
        });
      });
      await Promise.all(markedRuns());
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.stopSandbox).not.toHaveBeenCalled();
    },
  );

  it.each([
    { issue: "a bare row", tagged: false },
    { issue: "wake B", tagged: true },
  ])(
    "Retry from a bare active row sends the marked create only while it stays bare at issue (tagged only at issue: $issue)",
    async ({ tagged }) => {
      const row = await seedMarkedClaim("uncertain", false);
      const bareAwake = mocks.sandboxes[0];
      const bare = { ...bareAwake, state: "resuming" as const };
      mocks.sandboxes = [bare];
      mocks.issueRows = [bare];
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await untilBoundaryPassed(row);
      fireEvent.click(retry);
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: { status: "sending" },
        });
      });
      expect(syncCount("retry-driver")).toBe(1);
      // No queue was ever observed: the row is tagged only when the create
      // issues, before any render sees the tag.
      answerScopedSandboxRows([bareAwake]);
      mocks.issueRows = [
        tagged ? { ...bareAwake, wakeOperationId: operationB } : bareAwake,
      ];
      mocks.sandboxes = [bareAwake];
      act(() => {
        answerHost(SANDBOX_HOST, CODEX_READY);
      });

      if (!tagged) {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: {
            status: "uncertain",
            input: { initialMessage: { content: MESSAGE_CONTENT } },
          },
        });
      });
      await Promise.all(markedRuns());
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.stopSandbox).not.toHaveBeenCalled();
    },
  );

  it.each(RETRY_GAP_CASES)(
    "Retry gap: a queue $variant sends the marked create only for its own Awake",
    async ({ unmount, final }) => {
      const row = await seedMarkedClaim("uncertain", false);
      const bareAwake = mocks.sandboxes[0];
      const bare = { ...bareAwake, state: "resuming" as const };
      const queued = (id: string) => ({
        ...bare,
        wakeOperationId: id,
        capacityWaitSupported: true as const,
        capacityWait: { operationId: id, since: Date.now() },
      });
      const second = final === "A" ? operationA : operationB;
      const publishQueues = () => {
        answerScopedSandboxRows([queued(operationA)]);
        answerScopedSandboxRows([queued(second)]);
      };
      mocks.sandboxes = [bare];
      mocks.issueRows = [bare];
      answerHost(SANDBOX_HOST, CODEX_READY);
      const view = mount();
      const cache = trackScopedCacheSubscriptions();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await untilBoundaryPassed(row);
      const published = unmount
        ? null
        : publishAtRetryAcknowledgement(publishQueues);
      fireEvent.click(retry);
      // Published before the render, the queue invalidates the claim at once:
      // only the acknowledgement is waited for, not the transient sending.
      await waitFor(() => {
        expect(syncCount("retry-driver")).toBe(1);
      });
      if (unmount) {
        await waitFor(() => {
          expect(servedPending(row)).toMatchObject({
            dispatch: { status: "sending" },
          });
        });
      }
      if (published !== null) expect(published.ran()).toBe(true);
      const awake = {
        ...bareAwake,
        state: "awake" as const,
        wakeOperationId: second,
      };
      if (unmount) {
        view.unmount();
        // The accepted claim is still sending: its subscription outlives the view.
        expect(cache.open()).toBeGreaterThan(0);
        publishQueues();
        await reloadFromMain();
        remountOnScopedList();
      }
      answerScopedSandboxRows([awake]);
      mocks.sandboxes = [awake];
      act(() => {
        answerHost(SANDBOX_HOST, CODEX_READY);
      });

      if (final === "A") {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
        // Delivered: the claim is over, so its subscription is too.
        await waitFor(() => {
          expect(servedPending(row)).toMatchObject({
            dispatch: null,
            delivery: { chatId: row.chatId },
          });
        });
        cleanup();
        expect(cache.open()).toBe(0);
        return;
      }
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: {
            status: "uncertain",
            input: { initialMessage: { content: MESSAGE_CONTENT } },
          },
        });
      });
      await Promise.all(markedRuns());
      expect(createChatCalls()).toEqual([]);
      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.stopSandbox).not.toHaveBeenCalled();
      // Uncertain: the claim is held, not sending, so its subscription ends.
      cleanup();
      expect(cache.open()).toBe(0);
    },
  );

  /** Retry accepted by the strip with no dispatch driver mounted: main holds the request for an owner. */
  async function acceptMarkedRetryWithoutDriver(
    queued: (typeof mocks.sandboxes)[number],
  ): Promise<{
    readonly row: MarkedRow;
    readonly requestId: string;
    readonly cache: { readonly open: () => number };
  }> {
    const row = await seedMarkedClaim("uncertain", false);
    mocks.sandboxes = [queued];
    mocks.issueRows = [queued];
    answerHost(SANDBOX_HOST, CODEX_READY);
    mountStripWithoutDriver();
    const cache = trackScopedCacheSubscriptions();
    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    await untilBoundaryPassed(row);
    fireEvent.click(retry);
    await waitFor(() => {
      expect(servedRetryRequestId(row)).not.toBeNull();
    });
    const requestId = servedRetryRequestId(row);
    if (requestId === null) throw new Error("main holds no request");
    return { row, requestId, cache };
  }

  /** The owner mounts on the scoped list the absent driver's accepted Retry watched, now ending in `final`. */
  async function mountMarkedOwnerOn(
    final: (typeof mocks.sandboxes)[number],
  ): Promise<void> {
    publishScopedRows([final], Date.now() + 120_000);
    mocks.sandboxes = [final];
    await reloadFromMain();
    remountOnScopedList();
  }

  async function expectMarkedRetryHeld(row: MarkedRow): Promise<void> {
    await waitFor(() => {
      expect(syncCount("retry-driver")).toBe(1);
      expect(servedPending(row)).toMatchObject({
        dispatch: {
          status: "uncertain",
          input: { initialMessage: { content: MESSAGE_CONTENT } },
        },
      });
    });
    await Promise.all(markedRuns());
    expect(createChatCalls()).toEqual([]);
    expect(mocks.wake).not.toHaveBeenCalled();
    expect(mocks.stopSandbox).not.toHaveBeenCalled();
  }

  it.each(RETRY_ACCEPTANCE_CASES)(
    "Retry acceptance with the driver absent: $variant, for the marked claim",
    async ({ scenario }) => {
      const base = mocks.sandboxes[0];
      const awakeOf = (wakeOperationId: string, at: number) => ({
        ...base,
        state: "awake" as const,
        wakeOperationId,
        lastTransitionAt: at,
      });
      const { row } = await acceptMarkedRetryWithoutDriver(
        listedQueueRow(base, operationA, Date.now(), 1_000),
      );
      if (scenario === "remount hold") {
        await reloadFromMain();
        remountOnScopedList();
        cleanup();
      }
      if (scenario === "cancelled then B") {
        publishScopedRows(
          [
            {
              ...base,
              state: "suspended",
              wakeOperationId: operationA,
              capacityWaitSupported: true,
              failureCode: SANDBOX_CAPACITY_WAIT_CANCELLED,
              lastTransitionAt: 2_000,
            },
          ],
          Date.now() + 120_000,
        );
      }
      await mountMarkedOwnerOn(
        scenario === "matching A"
          ? awakeOf(operationA, 2_000)
          : awakeOf(operationB, 3_000),
      );

      if (scenario === "matching A") {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
        return;
      }
      await expectMarkedRetryHeld(row);
    },
  );

  it.each(RETRY_LAUNCH_CASES)(
    "Retry launch with the driver absent: $variant, for the marked claim",
    async ({ renews, queued }) => {
      const base = mocks.sandboxes[0];
      const since = Date.now();
      const { row } = await acceptMarkedRetryWithoutDriver(
        launchRow(base, operationA, since, { transitionAt: 1_000, queued }),
      );
      advanceClock(RETRY_LAUNCH_BUDGET_MS * 0.6);
      if (renews) {
        // A fresh answer for the same queue renews the launch.
        publishScopedRows(
          [launchRow(base, operationA, since, { transitionAt: 3_000, queued })],
          Date.now() + 120_000,
        );
        advanceClock(RETRY_LAUNCH_BUDGET_MS * 0.6);
      } else {
        advanceClock(RETRY_LAUNCH_BUDGET_MS);
        // A late answer cannot keep an expired launch.
        publishScopedRows(
          [launchRow(base, operationA, since, { transitionAt: 3_000, queued })],
          Date.now() + 120_000,
        );
      }
      await mountMarkedOwnerOn({
        ...base,
        state: "awake",
        wakeOperationId: operationA,
        lastTransitionAt: 4_000,
      });

      if (renews) {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
        return;
      }
      await expectMarkedRetryHeld(row);
    },
  );

  async function changeOriginBeforeTransfer(
    issued: string,
    row: MarkedRow,
    cache: { readonly open: () => number },
  ) {
    if (issued === "signed-out")
      act(() => {
        useAuthStore.getState().setSignedOut();
        userSignedIn();
      });
    if (issued === "failed-list") await failScopedList();
    if (issued === "old-journal") {
      const accepted = main.raw(row.retryKey);
      if (!accepted) throw new Error("Missing accepted retry");
      await failScopedList();
      expect(cache.open()).toBe(0);
      // Revocation could not reach the journal. A later read recovers its original bytes.
      main.setRaw(row.retryKey, accepted);
    }
  }

  it.each([
    { variant: "the same exact A", queuedFirst: true, issued: "A", writes: 1 },
    {
      variant: "origin retires the UUID after the consumer acknowledged it",
      queuedFirst: true,
      issued: "revoked-after-ack",
      writes: 0,
    },
    {
      variant: "A revoked by sign-out before transfer",
      queuedFirst: true,
      issued: "signed-out",
      writes: 0,
    },
    {
      variant: "A revoked while the journal still holds its old value",
      queuedFirst: true,
      issued: "old-journal",
      writes: 0,
    },
    {
      variant: "A revoked by failed LIST before transfer",
      queuedFirst: true,
      issued: "failed-list",
      writes: 0,
    },
    {
      variant: "A revoked by B before transfer, then A",
      queuedFirst: true,
      issued: "revoked",
      writes: 0,
    },
    {
      variant: "B at the final issue",
      queuedFirst: true,
      issued: "B",
      writes: 0,
    },
    {
      variant: "a bare row with no observer",
      queuedFirst: false,
      issued: "bare",
      writes: 0,
    },
  ] as const)(
    "Retry transfer to a window with no observer: $variant, for the marked claim",
    async ({ queuedFirst, issued, writes }) => {
      const base = mocks.sandboxes[0];
      const pressed = queuedFirst
        ? listedQueueRow(base, operationA, Date.now(), 1_000)
        : { ...base, state: "resuming" as const };
      const { row, cache } = await acceptMarkedRetryWithoutDriver(pressed);
      expect(cache.open()).toBeGreaterThan(0);
      await changeOriginBeforeTransfer(issued, row, cache);
      if (issued === "revoked") {
        publishScopedRows(
          [
            {
              ...pressed,
              state: "awake",
              capacityWait: undefined,
              wakeOperationId: operationB,
              lastTransitionAt: 1500,
            },
          ],
          Date.now() + 120_000,
        );
        expect(cache.open()).toBe(0);
      }
      if (issued === "A") revokeDispatchRetry(row.id, "older-request");
      const heldPending = main.raw(row.pendingKey);
      const heldRetry = main.raw(row.retryKey);
      // Only the serialized request crosses: the window's observer is
      // retired while main keeps the claim and the request.
      cleanup();
      usePendingSandboxSendStore.setState({ sends: {} });
      expect(cache.open()).toBe(0);
      // Clearing memory must not have tombstoned main: put back what it held.
      if (heldPending !== null) main.setRaw(row.pendingKey, heldPending);
      if (heldRetry !== null) main.setRaw(row.retryKey, heldRetry);
      expect(main.raw(row.pendingKey)).toBe(heldPending);
      expect(main.raw(row.retryKey)).toBe(heldRetry);
      await reloadFromMain();

      const awakeA = {
        ...base,
        state: "awake" as const,
        ...(queuedFirst ? { wakeOperationId: operationA } : {}),
        lastTransitionAt: 2_000,
      };
      mocks.sandboxes = [awakeA];
      // A fresh consumer window, seeded with the Awake row.
      mocks.issueRows = [awakeA];
      const gate = Promise.withResolvers<void>();
      onTestFinished(() => gate.resolve());
      const atIssue = vi.fn(() => gate.promise);
      if (issued === "revoked-after-ack") mocks.beforeIssue = atIssue;
      mount();
      if (issued === "revoked-after-ack") {
        await waitFor(() => expect(atIssue).toHaveBeenCalledTimes(1));
        const acknowledged =
          usePendingSandboxSendStore.getState().sends[row.id];
        const id = acknowledged.retryHandledId;
        if (!id) throw new Error("No Retry acknowledgement");
        expect(id).toBe(acknowledged.retryRequest?.id);
        expect(createChatCalls()).toHaveLength(0);
        // Retire only the shared record. The consuming renderer still has
        // matching A in its own cache and its in-memory proof is unchanged.
        revokeDispatchRetry(row.id, id);
        gate.resolve();
      }
      if (issued === "B") {
        mocks.issueRows = [
          { ...awakeA, wakeOperationId: operationB, lastTransitionAt: 3_000 },
        ];
      }

      if (writes === 1) {
        await waitForCreateChats(1);
        await Promise.all(markedRuns());
        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.wake).not.toHaveBeenCalled();
        expect(mocks.stopSandbox).not.toHaveBeenCalled();
        return;
      }
      await expectMarkedRetryHeld(row);
    },
  );

  it("Retry list error: a list error between the press and the consumer holds the marked claim even once the list recovers", async () => {
    const base = mocks.sandboxes[0];
    const { row } = await acceptMarkedRetryWithoutDriver(
      listedQueueRow(base, operationA, Date.now(), 1_000),
    );
    sandboxListState.failed = true;
    await failScopedList();
    sandboxListState.failed = false;
    await mountMarkedOwnerOn({
      ...base,
      state: "awake",
      wakeOperationId: operationA,
      lastTransitionAt: 2_000,
    });
    await expectMarkedRetryHeld(row);
  });

  it("Retry list error: after the list recovers the held marked claim keeps its message and its Retry, recovery alone sends nothing, and one Retry ends with exactly one issue", async () => {
    const base = mocks.sandboxes[0];
    const { row } = await acceptMarkedRetryWithoutDriver(
      listedQueueRow(base, operationA, Date.now(), 1_000),
    );
    sandboxListState.failed = true;
    await failScopedList();
    sandboxListState.failed = false;
    const recovered = {
      ...base,
      state: "awake" as const,
      wakeOperationId: operationA,
      lastTransitionAt: 2_000,
    };
    await mountMarkedOwnerOn(recovered);
    // The original message stays (the held check reads its content), and the
    // explicit Retry is offered.
    await expectMarkedRetryHeld(row);
    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    expect(createChatCalls()).toEqual([]);

    // One explicit Retry ends with exactly one issue.
    mocks.issueRows = [recovered];
    await untilBoundaryPassed(row);
    fireEvent.click(retry);
    await waitForCreateChats(1);
    await Promise.all(markedRuns());
    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.stopSandbox).not.toHaveBeenCalled();
  });

  it("Retry transfer keeps the intervening desktop winner and rejects a restored predecessor", async () => {
    const { row, requestId } = await acceptMarkedRetryWithoutDriver(
      listedQueueRow(mocks.sandboxes[0], operationA, Date.now(), 1000),
    );
    const original = main.raw(row.retryKey);
    const request =
      usePendingSandboxSendStore.getState().sends[row.id].retryRequest;
    if (!original || !request?.accepted)
      throw new Error("Missing accepted retry");
    const accepted = request.accepted;
    const publish = () =>
      requestPendingDispatchRetry({ ...request, id: row.id }, (next) => ({
        ...next,
        accepted,
      }));
    const attempts = () =>
      writesTo(row.retryKey).filter((kind) => kind === "put-retry").length;
    const before = attempts();
    // The outer renderer read A. B commits in main before C's write arrives.
    const winners: { id: string; journal: string }[] = [];
    main.beforeRetryWrite = () => {
      const winner = publish();
      if (!winner) throw new Error("Intervening Retry failed");
      const journal = main.raw(row.retryKey);
      if (!journal) throw new Error("Missing intervening journal");
      winners.push({ id: winner, journal });
    };
    const loser = publish();
    expect(attempts()).toBe(before + 2);
    expect(winners).toHaveLength(1);
    const [winner] = winners;
    expect(winner.id).not.toBe(requestId);
    expect.soft(loser).toBeNull();
    expect.soft(main.raw(row.retryKey)).toBe(winner.journal);
    revokeDispatchRetry(row.id, requestId);
    expect.soft(dispatchRetryAccepted(row.id, winner.id)).toBe(true);
    // Restoring B can authorize B only if no successor was accepted.
    main.setRaw(row.retryKey, winner.journal);
    expect.soft(dispatchRetryAccepted(row.id, winner.id)).toBe(loser === null);
    const successor = publish();
    if (!successor) throw new Error("Fresh Retry failed");
    expect(dispatchRetryAccepted(row.id, successor)).toBe(true);
    main.setRaw(row.retryKey, winner.journal);
    expect(dispatchRetryAccepted(row.id, winner.id)).toBe(false);
    main.setRaw(row.retryKey, original);
    expect(dispatchRetryAccepted(row.id, requestId)).toBe(false);
  });

  it("Retry transfer cannot revive A from the journal after another renderer published a replacement", async () => {
    const { row, requestId } = await acceptMarkedRetryWithoutDriver(
      listedQueueRow(mocks.sandboxes[0], operationA, Date.now(), 1000),
    );
    const held = main.raw(row.pendingKey);
    const original = main.raw(row.retryKey);
    const request =
      usePendingSandboxSendStore.getState().sends[row.id].retryRequest;
    if (!held || !original || !request?.accepted)
      throw new Error("Missing accepted retry");
    const accepted = request.accepted;
    cleanup();
    usePendingSandboxSendStore.setState({ sends: {} });
    main.setRaw(row.pendingKey, held);
    main.setRaw(row.retryKey, original);
    expect(dispatchRetryAccepted(row.id, requestId)).toBe(true);
    const replacement = requestPendingDispatchRetry(
      { ...request, id: row.id },
      (next) => ({ ...next, accepted }),
    );
    if (!replacement) throw new Error("No second Retry");
    expect(replacement).not.toBe(requestId);
    expect(dispatchRetryAccepted(row.id, replacement)).toBe(true);
    main.setRaw(row.retryKey, original);
    expect(dispatchRetryAccepted(row.id, requestId)).toBe(false);
  });

  it.each([1000, 5001])(
    "Retry invalidation at transition %i right after the strict observation presses no wake and writes nothing",
    async (lastTransitionAt) => {
      const row = await seedMarkedClaim("uncertain", false);
      const base = mocks.sandboxes[0];
      const rest = {
        ...base,
        state: "suspended" as const,
        capacityWaitSupported: true as const,
        lastTransitionAt: 5_000,
      };
      mocks.sandboxes = [rest];
      mocks.issueRows = [rest];
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await untilBoundaryPassed(row);
      // The launch is invalidated by a different resting transition, even if newer.
      main.onceAfterStrictObserve(() => {
        publishScopedRows(
          [{ ...rest, lastTransitionAt }],
          Date.now() + 120_000,
        );
      });
      fireEvent.click(retry);
      await waitFor(() => {
        expect(syncKinds()).toContain("observe-driver");
      });
      await expectMarkedRetryHeld(row);
    },
  );
});
