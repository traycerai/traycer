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
  pendingSendSurfaceKey,
  readStagedSandbox,
  seedMarkedClaim,
  servedPending,
  syncCount,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  createMessageSessionHarness,
  EMPTY_CHAT_RECORD,
  type MessageSessionHarness,
} from "./message-session-harness";
import { sessionBridge } from "./pending-sandbox-send-fixture";

describe("an accepted create whose receipt main holds for a while", () => {
  it("asks again after each wait, then records it delivered, never uncertain", async () => {
    const row = await seedMarkedClaim("sending", false);
    main.script("record-driver-receipt", "held", false);
    main.script("record-driver-receipt", "held", false);
    main.script("record-driver-receipt", "held", false);
    answerHost(SANDBOX_HOST, CODEX_READY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();

    await main.whenAsked("record-driver-receipt", 1);
    for (const [index, delayMs] of [100, 400, 1_500].entries()) {
      await act(() => vi.advanceTimersByTimeAsync(delayMs - 1));
      expect(syncCount("record-driver-receipt")).toBe(index + 1);
      expect(servedPending(row)).toMatchObject({
        dispatch: { status: "sending" },
      });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(syncCount("record-driver-receipt")).toBe(index + 2);
    }
    await act(() => Promise.all(markedRuns()));

    expect(servedPending(row)).toMatchObject({
      dispatch: null,
      delivery: { chatId: row.chatId },
    });
    expect(syncCount("uncertain-driver")).toBe(0);
    expect(createChatCalls()).toHaveLength(1);
    expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();
  });
});

/** The row's chat as the host serves it, holding one message of this id. */
function openChatHolding(
  row: MarkedRow,
  messageId: string,
): {
  readonly session: MessageSessionHarness;
  readonly show: () => void;
} {
  const session = createMessageSessionHarness({
    epicId: "epic-1",
    chatId: row.chatId,
    hostId: SANDBOX_HOST,
    userId: "user-1",
    settings: PICKED_SETTINGS,
  });
  sessionBridge.handle = session.handle;
  onTestFinished(() => {
    sessionBridge.handle = null;
    session.handle.dispose();
  });
  return {
    session,
    show: () => {
      session.showChat({
        ...EMPTY_CHAT_RECORD,
        settings: PICKED_SETTINGS,
        queue: { status: "idle", items: [] },
        runStatus: "idle",
        activeTurn: null,
        turnInProgress: false,
        pendingApprovals: [],
        messages: [
          {
            role: "user",
            messageId,
            sender: { type: "user", userId: "user-1" },
            message: {
              kind: "user",
              content: { type: "doc", content: [] },
              browserAnnotations: [],
            },
            timestamp: 1,
            sessionAnchor: null,
          },
        ],
      });
    },
  };
}

describe("an uncertain claim whose chat the window can read", () => {
  it("records the receipt once the chat holds its message, and the card goes", async () => {
    const row = await seedMarkedClaim("uncertain", false);
    const chat = openChatHolding(row, row.messageId);
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await screen.findByTestId("pending-sandbox-dispatch-retry");

    act(() => chat.show());

    await waitFor(() => {
      expect(servedPending(row)).toMatchObject({
        dispatch: null,
        delivery: { chatId: row.chatId },
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("pending-sandbox-dispatch")).toBeNull();
    });
    await waitFor(() => {
      expect(readStagedSandbox(pendingSendSurfaceKey(row.id))).toBeNull();
    });
    expect(syncCount("record-driver-receipt")).toBe(1);
    expect(createChatCalls()).toEqual([]);
  });

  it("asks again when main holds that receipt, then records it", async () => {
    const row = await seedMarkedClaim("uncertain", false);
    const chat = openChatHolding(row, row.messageId);
    main.script("record-driver-receipt", "held", false);
    answerHost(SANDBOX_HOST, CODEX_READY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();

    act(() => chat.show());
    await main.whenAsked("record-driver-receipt", 1);
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "uncertain" },
    });
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(syncCount("record-driver-receipt")).toBe(2);
    expect(servedPending(row)).toMatchObject({
      dispatch: null,
      delivery: { chatId: row.chatId },
    });
    expect(screen.queryByTestId("pending-sandbox-dispatch")).toBeNull();
    expect(readStagedSandbox(pendingSendSurfaceKey(row.id))).toBeNull();
    expect(createChatCalls()).toEqual([]);
  });

  it("stays uncertain when the chat does not hold its message", async () => {
    const row = await seedMarkedClaim("uncertain", false);
    const chat = openChatHolding(row, "another-message");
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await screen.findByTestId("pending-sandbox-dispatch-retry");
    await waitFor(() => {
      expect(sessionBridge.holds).toBe(1);
    });

    await act(async () => {
      chat.show();
      await Promise.resolve();
    });

    expect(syncCount("record-driver-receipt")).toBe(0);
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "uncertain" },
    });
    expect(screen.getByTestId("pending-sandbox-dispatch-retry")).toBeDefined();
  });

  it("opens no chat of a sleeping sandbox", async () => {
    const row = await seedMarkedClaim("uncertain", false);
    const chat = openChatHolding(row, row.messageId);
    mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({
      ...sandbox,
      state: "stopped" as const,
    }));
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await screen.findByTestId("pending-sandbox-dispatch-retry");

    await act(async () => {
      chat.show();
      await Promise.resolve();
    });

    expect(sessionBridge.holds).toBe(0);
    expect(syncCount("record-driver-receipt")).toBe(0);
    expect(servedPending(row)).toMatchObject({
      dispatch: { status: "uncertain" },
    });
  });
});
