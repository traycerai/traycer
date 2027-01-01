// The harness installs the desktop bridge before the stores load: keep it first.
import { z } from "zod";
import { appLogger } from "@/lib/logger";
import {
  AGENT_CHAT_NOTICE,
  CODEX_READY,
  SANDBOX_HOST,
  SEEDED,
  answerHost,
  createChatCalls,
  deliveryLines,
  expectDeliveredLine,
  holdLocksAsForeignWindow,
  main,
  markedRuns,
  mocks,
  mount,
  readListAnsweringAfter,
  pendingDispatchInFlight,
  reloadFromMain,
  seed,
  seedMarkedClaim,
  servedPending,
  servedRetryRequestId,
  servedStage,
  subsequencePrefix,
  syncCount,
  untilBoundaryPassed,
  syncKinds,
  toast,
  waitForCreateChats,
  writesTo,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SANDBOX_CANNOT_OPEN_TASK_COPY } from "@/hooks/epic/use-epic-attach-environment-mutation";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";

function chatClosedRefusal(): HostRpcError {
  return new HostRpcError({
    code: "AGENT_CHAT_READ_ONLY",
    message: "the host's sentence",
    requestId: "request-1",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

/** A transport failure, as the fence or the connection reports it. */
function abortedCreate(mayHaveDispatched: boolean): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "The connection closed.",
    requestId: "request-1",
    method: "epic.createChat",
    mayHaveDispatched,
  });
}

/** The marked row's create has settled in the real driver. */
async function runsSettled(): Promise<void> {
  await Promise.all(markedRuns());
}

/** Main recorded a definite refusal: stage first, then the claim ends. */
async function expectRecordedRefusal(row: MarkedRow): Promise<void> {
  const line = await screen.findByTestId("sandbox-refusal-line");
  await runsSettled();
  expect(line.getAttribute("data-refusal")).toBe("not-sent");
  expect(screen.getByTestId("sandbox-refusal-send-again")).toBeDefined();
  await waitFor(() => {
    expect(screen.getByTestId("sandbox-refusal-cancel")).toBeDefined();
  });
  expect(createChatCalls()).toHaveLength(1);
  expect(syncCount("refuse-driver")).toBe(1);
  expect(syncCount("uncertain-driver")).toBe(0);
  expect(servedStage(row)?.failure).toEqual({ kind: "not-sent" });
  expect(servedPending(row)?.dispatch).toBeNull();
  expect(pendingDispatchInFlight(row.id)).toBe(false);
  expect(
    subsequencePrefix(syncKinds(), [
      "prepare-driver",
      "observe-driver",
      "prepare-driver",
      "prepare-driver",
      "refuse-driver",
    ]),
  ).toEqual([
    "prepare-driver",
    "observe-driver",
    "prepare-driver",
    "prepare-driver",
    "refuse-driver",
  ]);
  expect(writesTo(row.pendingKey)).toEqual([]);
}

/** Main recorded that the create may have left, and Retry is offered. */
async function expectRecordedUncertainty(row: MarkedRow): Promise<void> {
  const dispatch = await screen.findByTestId("pending-sandbox-dispatch");
  await runsSettled();
  expect(
    within(dispatch).getByText("Couldn't confirm the bot was created."),
  ).toBeDefined();
  expect(screen.getByTestId("pending-sandbox-dispatch-retry")).toBeDefined();
  expect(syncCount("uncertain-driver")).toBe(1);
  expect(syncCount("refuse-driver")).toBe(0);
  expect(servedPending(row)).toMatchObject({
    dispatch: { status: "uncertain" },
  });
  expect(pendingDispatchInFlight(row.id)).toBe(false);
  expect(createChatCalls()).toHaveLength(1);
  expect(writesTo(row.pendingKey)).toEqual([]);
}

describe("a marked claimed row's create outcome, recorded by main", () => {
  it("logs one delivery timing line for a delivered marked send, with each step in order", async () => {
    const { lines } = deliveryLines();
    const info = vi.spyOn(appLogger, "info");
    const receipts = (): unknown[] =>
      info.mock.calls
        .filter(([message]) => message === "[sandbox-delivery] receipt")
        .map(([, fields]) => fields);
    seed({
      ...SEEDED,
      send: {
        id: "send-marked-timing",
        landingSource: {
          draftId: "draft-1",
          windowId: "window-1",
          ownershipEpoch: null,
          clearRevision: 0,
        },
      },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    readListAnsweringAfter(50);
    mount();

    await waitFor(() => {
      expect(lines()).toHaveLength(1);
    });
    await runsSettled();
    // Main wrote this claim: the marked path, not the window's own store.
    expect(syncCount("record-driver-receipt")).toBe(1);
    expectDeliveredLine(lines()[0], "send-marked-timing");
    // The late ticks are read on a later task, so they follow the line.
    await waitFor(() => {
      expect(receipts()).toHaveLength(1);
    });
    const receipt = z
      .object({
        pendingId: z.literal("send-marked-timing"),
        receiptRegisterMs: z.number().nonnegative(),
        receiptIpcMs: z.number().nonnegative(),
      })
      .safeParse(receipts()[0]);
    expect(receipt.error).toBeUndefined();
  });

  it("refuses a create answered with a refusal, on the same line a legacy row shows", async () => {
    const row = await seedMarkedClaim("sending", false);
    mocks.createChatRefusal = {
      kind: "local-store-unavailable",
      message: "The local store is busy.",
      remedy: "Try again after the other window closes.",
    };
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await expectRecordedRefusal(row);

    seed(SEEDED);
    await waitFor(() => {
      expect(screen.getAllByTestId("sandbox-refusal-line")).toHaveLength(2);
    });
    const lines = screen.getAllByTestId("sandbox-refusal-line");
    const sentences = lines.map((line) => line.firstElementChild?.textContent);
    expect(lines.map((line) => line.getAttribute("data-refusal"))).toEqual([
      "not-sent",
      "not-sent",
    ]);
    expect(sentences[0]).toBeTruthy();
    expect(sentences[1]).toBe(sentences[0]);
    expect(screen.getAllByTestId("sandbox-refusal-send-again")).toHaveLength(2);
    await waitFor(() => {
      expect(screen.getAllByTestId("sandbox-refusal-cancel")).toHaveLength(2);
    });
  });

  it("refuses a create the chat's host refuses, and says the chat's sentence once", async () => {
    const warning = vi.spyOn(toast, "warning");
    onTestFinished(() => warning.mockRestore());
    const row = await seedMarkedClaim("sending", false);
    mocks.createChatError = chatClosedRefusal();
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await expectRecordedRefusal(row);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0][0]).toBe(AGENT_CHAT_NOTICE);
  });

  it("refuses a create whose sandbox may not open the task, and says so once", async () => {
    const error = vi.spyOn(toast, "error");
    onTestFinished(() => error.mockRestore());
    const row = await seedMarkedClaim("sending", false);
    mocks.createChatError = new HostRpcError({
      code: "FORBIDDEN",
      message: "This request does not have editor access to the epic",
      requestId: "request-1",
      method: "epic.createChat",
      fatalDetails: null,
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await expectRecordedRefusal(row);
    expect(error.mock.calls.map(([message]) => message)).toEqual([
      SANDBOX_CANNOT_OPEN_TASK_COPY,
    ]);
  });

  it("records a create that may have reached the host as uncertain and offers Retry", async () => {
    const row = await seedMarkedClaim("sending", false);
    mocks.createChatError = abortedCreate(true);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await expectRecordedUncertainty(row);
  });

  it("records the fence's not-sent abort as uncertain too, with the same Retry", async () => {
    const row = await seedMarkedClaim("sending", false);
    mocks.createChatError = abortedCreate(false);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await expectRecordedUncertainty(row);
  });

  it("keeps its latch when main cannot record an uncertain create, and sends nothing again", async () => {
    const row = await seedMarkedClaim("sending", false);
    main.script("uncertain-driver", "uncertain", false);
    mocks.createChatError = abortedCreate(true);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(1);
    await waitFor(() => {
      expect(syncCount("uncertain-driver")).toBe(1);
    });
    await runsSettled();
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "sending" },
    });

    const runsBefore = markedRuns().length;
    await reloadFromMain();
    mount();
    await waitFor(() => {
      expect(document.body.textContent).toContain("fix the login bug");
    });
    expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(createChatCalls()).toHaveLength(1);
    expect(markedRuns()).toHaveLength(runsBefore);
  });

  it("logs a marked send whose claim main refuses as not-sent", async () => {
    const { lines } = deliveryLines();
    const finish = main.finish.bind(main);
    const refuseClaim = vi
      .spyOn(main, "finish")
      .mockImplementation((request) =>
        request.kind === "claim-driver" ? "held" : finish(request),
      );
    onTestFinished(() => {
      refuseClaim.mockRestore();
    });
    seed({
      ...SEEDED,
      send: {
        id: "send-marked-claim-held",
        landingSource: {
          draftId: "draft-1",
          windowId: "window-1",
          ownershipEpoch: null,
          clearRevision: 0,
        },
      },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(lines()).toHaveLength(1);
    });
    await runsSettled();
    expect(lines()).toEqual([
      expect.objectContaining({
        pendingId: "send-marked-claim-held",
        outcome: "not-sent",
      }),
    ]);
    expect(lines()[0]).not.toHaveProperty("claimedMs");
    expect(createChatCalls()).toEqual([]);
  });

  it("refuses the repeat of an accepted create, once Retry sends the same request again", async () => {
    const row = await seedMarkedClaim("sending", false);
    // The first ask and the one after each of the four waits.
    for (let ask = 0; ask < 5; ask += 1)
      main.script("record-driver-receipt", "held", false);
    answerHost(SANDBOX_HOST, CODEX_READY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();

    await main.whenAsked("record-driver-receipt", 1);
    await act(() => vi.advanceTimersByTimeAsync(100 + 400 + 1_500 + 5_000));
    vi.useRealTimers();
    const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
    await runsSettled();
    expect(createChatCalls()).toHaveLength(1);
    expect(syncCount("record-driver-receipt")).toBe(5);
    expect(syncCount("uncertain-driver")).toBe(1);
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "uncertain" },
    });

    mocks.createChatError = chatClosedRefusal();
    await untilBoundaryPassed(row);
    fireEvent.click(retry);

    await waitForCreateChats(2);
    const line = await screen.findByTestId("sandbox-refusal-line");
    await runsSettled();
    expect(line.getAttribute("data-refusal")).toBe("not-sent");
    expect(screen.getByTestId("sandbox-refusal-send-again")).toBeDefined();
    await waitFor(() => {
      expect(screen.getByTestId("sandbox-refusal-cancel")).toBeDefined();
    });

    const requestId = servedRetryRequestId(row);
    expect(requestId).not.toBeNull();
    expect(writesTo(row.retryKey)).toEqual(["put-retry"]);
    expect(syncCount("retry-driver")).toBe(1);
    const published = main.calls.findIndex(
      (call) => call.writeKind === "put-retry" && call.key === row.retryKey,
    );
    const consumed = main.calls.findIndex(
      (call) => call.kind === "retry-driver",
    );
    expect(published).toBeGreaterThanOrEqual(0);
    expect(consumed).toBeGreaterThan(published);
    expect(
      subsequencePrefix(syncKinds(), [
        "uncertain-driver",
        "retry-driver",
        "prepare-driver",
        "observe-driver",
        "refuse-driver",
      ]),
    ).toEqual([
      "uncertain-driver",
      "retry-driver",
      "prepare-driver",
      "observe-driver",
      "refuse-driver",
    ]);
    expect(servedPending(row)).toMatchObject({
      dispatch: null,
      retryHandledId: requestId,
    });
    expect(servedStage(row)?.failure).toEqual({ kind: "not-sent" });

    const creates = createChatCalls();
    expect(creates).toHaveLength(2);
    for (const create of creates) {
      expect(create.input.chatId).toBe(row.chatId);
      expect(create.input.initialMessage?.messageId).toBe(row.messageId);
      expect(create.input.initialMessage?.clientActionId).toBe(
        row.clientActionId,
      );
    }
    expect(pendingDispatchInFlight(row.id)).toBe(false);
    expect(writesTo(row.pendingKey)).toEqual([]);
  });

  it("records a claimed row whose sandbox rests as uncertain once, with Retry and no create", async () => {
    const row = await seedMarkedClaim("sending", false);
    mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({
      ...sandbox,
      state: "stopped" as const,
    }));
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await screen.findByTestId("pending-sandbox-dispatch-retry");
    expect(syncCount("uncertain-driver")).toBe(1);
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "uncertain" },
    });
    expect(createChatCalls()).toEqual([]);
    expect(markedRuns()).toHaveLength(0);
    expect(pendingDispatchInFlight(row.id)).toBe(false);
    expect(writesTo(row.pendingKey)).toEqual([]);
  });

  it("consumes no Retry that is absent or already handled", async () => {
    const absent = await seedMarkedClaim("uncertain", false);
    const handled = await seedMarkedClaim("uncertain", true);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(
        screen.getAllByTestId("pending-sandbox-dispatch-retry"),
      ).toHaveLength(2);
    });
    expect(syncCount("retry-driver")).toBe(0);
    expect(writesTo(absent.retryKey)).toEqual([]);
    expect(writesTo(handled.retryKey)).toEqual([]);
    expect(servedPending(absent)).toMatchObject({
      dispatch: { status: "uncertain" },
    });
    expect(servedPending(handled)).toMatchObject({
      dispatch: { status: "uncertain" },
      retryHandledId: servedRetryRequestId(handled),
    });
    expect(createChatCalls()).toEqual([]);
  });

  it("publishes a Retry from a window that does not own the send, and consumes nothing", async () => {
    const row = await seedMarkedClaim("uncertain", false);
    holdLocksAsForeignWindow();
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );

    await waitFor(() => {
      expect(writesTo(row.retryKey)).toEqual(["put-retry"]);
    });
    expect(servedRetryRequestId(row)).not.toBeNull();
    expect(syncCount("retry-driver")).toBe(0);
    expect(syncCount("prepare-driver")).toBe(0);
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "uncertain" },
    });
    expect(createChatCalls()).toEqual([]);
  });
});
