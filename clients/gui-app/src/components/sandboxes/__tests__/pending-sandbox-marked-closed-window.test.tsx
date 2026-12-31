// The harness installs the desktop bridge before the stores load: keep it first.
import * as closed from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";

// The window opened afterwards: its own modules, so nothing the closed one held
// in memory (the run in flight, its reservation) is carried over.
vi.resetModules();
const reopened = await import("./marked-pending-send-harness");

describe("a window closed while its held receipt is asked again", () => {
  it("leaves the claim sending, and the next window sends the same IDs and records the receipt", async () => {
    const row = await closed.seedMarkedClaim("sending", false);
    closed.main.script("record-driver-receipt", "held", false);
    closed.main.script("record-driver-receipt", "held", false);
    closed.answerHost(closed.SANDBOX_HOST, closed.CODEX_READY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    closed.mount();
    await closed.main.whenAsked("record-driver-receipt", 1);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(closed.syncCount("record-driver-receipt")).toBe(2);

    // The window goes away: its view and every wait it was in.
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();

    expect(closed.syncCount("uncertain-driver")).toBe(0);
    expect(closed.servedPending(row)).toMatchObject({
      dispatch: { status: "sending" },
    });

    for (const key of [row.pendingKey, row.stageKey]) {
      const raw = closed.main.raw(key);
      if (raw === null) throw new Error(`main serves no ${key}`);
      reopened.main.setRaw(key, raw);
    }
    await reopened.usePendingSandboxSendStore.persist.rehydrate();
    await reopened.useStagedSandboxStore.persist.rehydrate();
    reopened.answerHost(reopened.SANDBOX_HOST, reopened.CODEX_READY);
    reopened.mount();

    await reopened.waitForCreateChats(1);
    await reopened.main.whenAsked("record-driver-receipt", 1);
    await act(() => Promise.all(reopened.markedRuns()));

    for (const create of [
      ...closed.createChatCalls(),
      ...reopened.createChatCalls(),
    ]) {
      expect(create.input.chatId).toBe(row.chatId);
      expect(create.input.initialMessage?.messageId).toBe(row.messageId);
      expect(create.input.initialMessage?.clientActionId).toBe(
        row.clientActionId,
      );
    }
    expect(closed.createChatCalls()).toHaveLength(1);
    expect(reopened.servedPending(row)).toMatchObject({
      dispatch: null,
      delivery: { chatId: row.chatId },
    });
    expect(reopened.syncCount("uncertain-driver")).toBe(0);
  });
});
