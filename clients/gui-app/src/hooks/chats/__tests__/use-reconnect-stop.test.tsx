import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { runningActiveTurn } from "@/stores/chats/__tests__/held-records-host-fixture";
import {
  CHAT_ID,
  EPIC_ID,
  emitSnapshot,
  openHarness,
  reconnectWith,
  type Harness,
} from "@/stores/chats/__tests__/reaction-store-harness";
import { connectionChatAccessVerdict } from "@/stores/chats/chat-session-store";
import { useReconnectStop } from "../use-reconnect-stop";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({
    auth: { environmentCloud: () => ({ onOriginSignIn: () => true }) },
  }),
}));

const RUNNING = {
  runStatus: "running",
  turnInProgress: true,
  activeTurn: runningActiveTurn(),
  chatRole: { kind: "bot" },
  accessVerdict: { kind: "allowed" },
  publication: { kind: "published" },
} as const;
const TURN = RUNNING.activeTurn.turnId;
let harness: Harness;

beforeEach(() => {
  harness = openHarness(RUNNING);
  harness.callbacks().onConnectionStatus("reconnecting", null, null, null);
});

afterEach(() => {
  cleanup();
  harness.handle.dispose();
});

function stoppedTurns() {
  return harness.sent.flatMap((frame) =>
    frame.kind === "stop" ? [frame.turnId] : [],
  );
}

function stopDuringOutage() {
  const session = harness.handle.store;
  const { result } = renderHook(() => {
    const state = useStore(session);
    const open = state.connectionStatus === "open";
    const access = connectionChatAccessVerdict(state);
    return useReconnectStop({
      session,
      turnId: state.activeTurn?.turnId ?? null,
      capturing: !open || access.kind === "pending",
      allowed: open && access.kind === "allowed",
      refused: access.kind === "refused",
      stop: state.stopTurn,
    });
  });
  act(() => {
    result.current.press();
  });
  expect(result.current.waiting).toBe(true);
  act(() => {
    harness.callbacks().onConnectionStatus("open", null, null, null);
  });
  expect(stoppedTurns()).toEqual([]);
  act(() => emitSnapshot(harness, RUNNING));
  expect(stoppedTurns()).toEqual([TURN]);
  return result;
}

function acknowledge(status: "accepted" | "rejected") {
  const frame = harness.sent.at(-1);
  if (frame?.kind !== "stop") throw new Error("Expected a Stop frame");
  act(() => {
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: frame.clientActionId,
      action: "stop",
      status,
      reason: status === "rejected" ? "Stop refused" : null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
  });
}

describe("useReconnectStop", () => {
  it("retries a lost Stop on the next connection and releases the control on acknowledgement", () => {
    const result = stopDuringOutage();
    act(() => emitSnapshot(harness, RUNNING));
    expect(stoppedTurns()).toEqual([TURN]);
    act(() => reconnectWith(harness, RUNNING));
    expect(stoppedTurns()).toEqual([TURN, TURN]);
    acknowledge("accepted");
    expect(result.current.waiting).toBe(false);
  });

  it("allows a second press after rejection without retrying immediately", () => {
    const result = stopDuringOutage();
    acknowledge("rejected");
    expect(result.current.waiting).toBe(false);
    expect(stoppedTurns()).toEqual([TURN]);
    act(() => {
      result.current.press();
    });
    expect(stoppedTurns()).toEqual([TURN, TURN]);
    acknowledge("accepted");
    act(() => reconnectWith(harness, RUNNING));
    expect(stoppedTurns()).toEqual([TURN, TURN]);
  });

  it("retries a rejection on a fresh snapshot and never replays the accepted retry", () => {
    stopDuringOutage();
    acknowledge("rejected");
    act(() => emitSnapshot(harness, RUNNING));
    expect(stoppedTurns()).toEqual([TURN, TURN]);
    acknowledge("accepted");
    act(() => reconnectWith(harness, RUNNING));
    expect(stoppedTurns()).toEqual([TURN, TURN]);
  });

  it("drops an unanswered retry when the next connection shows a different turn", () => {
    const result = stopDuringOutage();
    act(() => reconnectWith(harness, RUNNING));
    act(() =>
      reconnectWith(harness, {
        ...RUNNING,
        activeTurn: { ...RUNNING.activeTurn, turnId: "next-turn" },
      }),
    );
    expect(stoppedTurns()).toEqual([TURN, TURN]);
    expect(result.current.waiting).toBe(false);
  });
});
