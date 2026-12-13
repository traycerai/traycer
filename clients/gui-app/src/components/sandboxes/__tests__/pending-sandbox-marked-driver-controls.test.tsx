// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  SANDBOX_HOST,
  SEEDED,
  SEND_ID,
  answerHost,
  createChatCalls,
  deferred,
  legacyRuns,
  main,
  markedRuns,
  mocks,
  mount,
  pendingDispatchInFlight,
  reloadFromMain,
  seed,
  seedMarkedClaim,
  servedPending,
  servedPendingOf,
  servedRetryRequestId,
  subsequencePrefix,
  syncCount,
  untilBoundaryPassed,
  syncKinds,
  usePendingSandboxSendStore,
  waitForCreateChats,
  writesTo,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";

/** Every create the host saw for this row's chat, in order. */
function createsOf(row: MarkedRow) {
  return createChatCalls().filter((call) => call.input.chatId === row.chatId);
}

describe("a marked row and a legacy row in one window", () => {
  it("drives each through its own runner, with one create each and no write of the legacy lifecycle to the marked record", async () => {
    const row = await seedMarkedClaim("sending", false);
    seed(SEEDED);
    const create = deferred<CreateChatResponseV12>();
    mocks.createChatDeferred = create.promise;
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitForCreateChats(2);
    const legacyInput = servedPendingOf(SEND_ID)?.dispatch;
    expect(legacyInput).toBeTruthy();
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(pendingDispatchInFlight(SEND_ID)).toBe(true);
    expect(markedRuns().length).toBeGreaterThan(0);
    expect(legacyRuns().length).toBeGreaterThan(0);

    // A reload of the stores and a re-render of both drivers, mid-flight.
    await usePendingSandboxSendStore.persist.rehydrate();
    answerHost(SANDBOX_HOST, CODEX_READY);
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(pendingDispatchInFlight(SEND_ID)).toBe(true);
    expect(createChatCalls()).toHaveLength(2);

    create.resolve({ chatId: row.chatId });
    await Promise.all([...markedRuns(), ...legacyRuns()]);

    expect(createsOf(row)).toHaveLength(1);
    expect(createChatCalls()).toHaveLength(2);
    expect(pendingDispatchInFlight(row.id)).toBe(false);
    expect(pendingDispatchInFlight(SEND_ID)).toBe(false);
    expect(servedPending(row)).toMatchObject({
      dispatch: null,
      delivery: { chatId: row.chatId },
    });
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery).not.toBeNull();

    // The legacy create goes out as its record holds it, with no signal added.
    const markedRequest = createsOf(row)[0].input;
    const legacyRequest = createChatCalls().filter(
      (call) => call.input.chatId !== row.chatId,
    )[0].input;
    expect(Object.keys(legacyRequest).sort()).toEqual(
      Object.keys(markedRequest).sort(),
    );

    expect(
      subsequencePrefix(syncKinds(), [
        "prepare-driver",
        "check-driver",
        "observe-driver",
        "cancel",
        "prepare-driver",
        "check-driver",
        "cancel",
        "prepare-driver",
        "check-driver",
        "record-driver-receipt",
        "cancel",
      ]),
    ).toEqual([
      "prepare-driver",
      "check-driver",
      "observe-driver",
      "cancel",
      "prepare-driver",
      "check-driver",
      "cancel",
      "prepare-driver",
      "check-driver",
      "record-driver-receipt",
      "cancel",
    ]);
    expect(writesTo(row.pendingKey)).toEqual([]);
  });
});

describe("an accepted create whose receipt main did not record", () => {
  it.each(["held", "uncertain"] as const)(
    "records the claim uncertain on a %s receipt, then settles with one repeat create after Retry",
    async (answer) => {
      const row = await seedMarkedClaim("sending", false);
      main.script("record-driver-receipt", answer, false);
      answerHost(SANDBOX_HOST, CODEX_READY);
      mount();

      const retry = await screen.findByTestId("pending-sandbox-dispatch-retry");
      await Promise.all(markedRuns());
      expect(syncCount("record-driver-receipt")).toBe(1);
      expect(syncCount("uncertain-driver")).toBe(1);
      expect(pendingDispatchInFlight(row.id)).toBe(false);
      expect(createsOf(row)).toHaveLength(1);
      expect(servedPending(row)).toMatchObject({
        dispatch: { status: "uncertain" },
      });

      // The host answers its own opening again with the chat and nothing more.
      mocks.createChatDeferred = Promise.resolve({ chatId: row.chatId });
      await untilBoundaryPassed(row);
      fireEvent.click(retry);

      await waitForCreateChats(2);
      await waitFor(() => {
        expect(servedPending(row)).toMatchObject({
          dispatch: null,
          delivery: { chatId: row.chatId },
        });
      });
      await Promise.all(markedRuns());
      const requestId = servedRetryRequestId(row);
      expect(requestId).not.toBeNull();
      expect(servedPending(row)?.retryHandledId).toBe(requestId);
      expect(syncCount("retry-driver")).toBe(1);
      expect(syncCount("record-driver-receipt")).toBe(2);
      expect(
        subsequencePrefix(syncKinds(), [
          "uncertain-driver",
          "retry-driver",
          "prepare-driver",
          "observe-driver",
          "record-driver-receipt",
        ]),
      ).toEqual([
        "uncertain-driver",
        "retry-driver",
        "prepare-driver",
        "observe-driver",
        "record-driver-receipt",
      ]);
      const creates = createsOf(row);
      expect(creates).toHaveLength(2);
      for (const create of creates) {
        expect(create.input.initialMessage?.messageId).toBe(row.messageId);
        expect(create.input.initialMessage?.clientActionId).toBe(
          row.clientActionId,
        );
      }
      expect(pendingDispatchInFlight(row.id)).toBe(false);
      expect(writesTo(row.pendingKey)).toEqual([]);

      await reloadFromMain();
      expect(
        usePendingSandboxSendStore.getState().sends[row.id]?.delivery,
      ).toMatchObject({ chatId: row.chatId });
    },
  );

  it("keeps its latch until restart, with no Retry, when main's receipt is delivered but unconfirmed", async () => {
    const row = await seedMarkedClaim("sending", false);
    main.script("record-driver-receipt", "uncertain", true);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(syncCount("record-driver-receipt")).toBe(1);
    });
    await Promise.all(markedRuns());
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    expect(pendingDispatchInFlight(row.id)).toBe(true);
    expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();
    expect(syncCount("uncertain-driver")).toBe(0);
    expect(writesTo(row.retryKey)).toEqual([]);
    expect(createsOf(row)).toHaveLength(1);
  });
});
