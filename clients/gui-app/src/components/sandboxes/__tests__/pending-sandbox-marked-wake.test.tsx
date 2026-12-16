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
  servedStage,
  subsequencePrefix,
  syncCount,
  syncKinds,
  untilBoundaryPassed,
  type MarkedRow,
  waitForCreateChats,
  writesTo,
  MESSAGE_CONTENT,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  RETRY_LEARNS_WAKE_CASES,
  answerScopedSandboxRows,
  sandboxListState,
  userSignedIn,
} from "./pending-sandbox-send-fixture";
import {
  act,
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
      const row = await retryMarkedOn(queuedRow(outer));
      const next = {
        ...awake,
        state: "awake" as const,
        wakeOperationId: operationB,
      };
      mocks.sandboxes = [next];
      mocks.issueRows = [next];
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
      expect(syncCount("retry-driver")).toBe(1);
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
    { after: "awake B", wake: { wakeOperationId: operationB } },
    { after: "an unnamed awake row", wake: {} },
  ])(
    "keeps the marked claim uncertain and writes nothing for a Retry before the sandbox list is known, then queued A cancelled while unmounted and $after",
    async ({ wake }) => {
      const row = await seedMarkedClaim("uncertain", false);
      const awake = mocks.sandboxes[0];
      sandboxListState.pending = true;
      mocks.issueRows = null;
      answerHost(SANDBOX_HOST, CODEX_READY);
      const view = mount();
      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await untilBoundaryPassed(row);
      fireEvent.click(retry);
      await waitFor(() => expect(syncCount("retry-driver")).toBe(1));

      sandboxListState.pending = false;
      mocks.sandboxes = [
        {
          ...awake,
          state: "resuming",
          wakeOperationId: operationA,
          capacityWaitSupported: true,
          capacityWait: { operationId: operationA, since: Date.now() },
        },
      ];
      act(() => {
        answerHost(SANDBOX_HOST, CODEX_READY);
      });
      view.unmount();
      // A is cancelled while no window watches: the next row read is Awake.
      const following = { ...awake, state: "awake" as const, ...wake };
      mocks.sandboxes = [following];
      mocks.issueRows = [following];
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
      expect(syncCount("retry-driver")).toBe(1);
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
});
