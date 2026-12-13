// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  SANDBOX_HOST,
  answerHost,
  createChatCalls,
  main,
  markedRuns,
  mocks,
  mount,
  pendingDispatchInFlight,
  seedMarkedClaim,
  servedPending,
  stageRetryKeyOf,
  subsequencePrefix,
  syncCount,
  untilBoundaryPassed,
  syncKinds,
  waitForCreateChats,
  writesTo,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";

describe("a refused marked row's send-again, consumed by its owner under main's proof", () => {
  it("clears the failed stage, claims, sends once and records the receipt", async () => {
    const row = await seedMarkedClaim("sending", false);
    mocks.createChatRefusal = {
      kind: "local-store-unavailable",
      message: "The local store is busy.",
      remedy: "Try again after the other window closes.",
    };
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    const sendAgain = await screen.findByTestId("sandbox-refusal-send-again");
    await Promise.all(markedRuns());
    expect(createChatCalls()).toHaveLength(1);
    expect(servedPending(row)?.dispatch).toBeNull();

    mocks.createChatRefusal = null;
    await untilBoundaryPassed(row);
    fireEvent.click(sendAgain);

    await waitForCreateChats(2);
    // The claim's IDs are the renderer's own; the receipt names the one it sent.
    const sentChatId = createChatCalls()[1].input.chatId;
    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: sentChatId },
      });
    });
    await Promise.all(markedRuns());
    expect(
      subsequencePrefix(syncKinds(), [
        "refuse-driver",
        "observe-driver",
        "claim-driver",
        "observe-driver",
        "record-driver-receipt",
      ]),
    ).toEqual([
      "refuse-driver",
      "observe-driver",
      "claim-driver",
      "observe-driver",
      "record-driver-receipt",
    ]);
    // Delivered: the failed stage is gone with the send.
    expect(main.raw(row.stageKey)).toBe("null");
    expect(syncCount("claim-driver")).toBe(1);
    expect(createChatCalls()).toHaveLength(2);
    expect(pendingDispatchInFlight(row.id)).toBe(false);
    expect(writesTo(row.pendingKey)).toEqual([]);
    expect(main.raw(stageRetryKeyOf(row.id))).not.toBeNull();
  });
});
