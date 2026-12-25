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
  seedMarkedClaim,
  servedPending,
  subsequencePrefix,
  syncCount,
  syncKinds,
  untilBoundaryPassed,
  waitForCreateChats,
  writesTo,
} from "./marked-pending-send-harness";
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { SANDBOX_START_SLOT_UNAVAILABLE } from "@traycer/protocol/host/sandbox-control";
import { sandboxWakeRefusalMessage } from "@traycer-clients/shared/host-client/sandbox-control";

describe("a marked claim whose sandbox is awake", () => {
  it("delivers its message once, with no Retry, on the list read before its run", async () => {
    const row = await seedMarkedClaim("sending", false);
    // The run moves the send's boundary past this read, as a real list's is.
    mocks.listReadSentAt = Date.now();
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    await Promise.all(markedRuns());
    expect(createChatCalls()).toHaveLength(1);
    expect(syncCount("retry-driver")).toBe(0);
    expect(syncCount("uncertain-driver")).toBe(0);
    expect(mocks.wake).not.toHaveBeenCalled();
  });
});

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
          sandboxWakeRefusalMessage(SANDBOX_START_SLOT_UNAVAILABLE, false) ??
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
});
