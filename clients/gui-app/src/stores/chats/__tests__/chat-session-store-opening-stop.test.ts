/** Real session and pending action fold, with the transport held at dispatch. */
import { expect, it, onTestFinished } from "vitest";
import { resolvedTurnStatus } from "../chat-run-activity";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { queuedPrompt, CONTENT, SETTINGS } from "./reaction-store-harness";
import { composerStopAction } from "@/components/chat/queued-message-stages";
import {
  stopOpening,
  showSentDraft,
  markSentDraftDelivered,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "./chat-session-test-support";

const address = {
  epicId: "task",
  chatId: "chat",
  hostId: "home",
  snapshotHostId: "home",
  userId: "owner",
};
const seed = { ...address, messageId: "first", clientActionId: "send-first" };

function session() {
  const chat = createLegacyChatSessionHarness(address);
  onTestFinished(() => chat.handle.dispose());
  const state = chat.handle.store.getState;
  const current = () => composerStopAction(state());
  const adopt = () => state().adoptOpeningStop?.(stopOpening(seed));
  const snapshot = (
    messageId: string | null,
    turnId: string,
    canAct: boolean,
  ) => {
    const callbacks = chat.callbacks();
    emitLegacySnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) =>
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              access: {
                ...frame.snapshot.access,
                role: "owner",
                ownerUserId: address.userId,
                canAct,
              },
              runStatus: messageId ? "running" : "idle",
              activeTurn: messageId
                ? {
                    agentMode: "regular",
                    sameTurnSteeringSupported: false,
                    turnId,
                    status: "running",
                    harnessId: "claude",
                    model: "haiku",
                    profileId: null,
                    userMessageId: messageId,
                    startedAt: 2,
                    updatedAt: 2,
                    reasoningEffort: null,
                    serviceTier: null,
                  }
                : null,
            },
          }),
      },
      address,
      { pendingFallback: undefined, pendingReturn: undefined },
    );
  };
  const ack = (clientActionId: string, accepted: boolean) =>
    chat.callbacks().onActionAck({
      epicId: address.epicId,
      chatId: address.chatId,
      kind: "actionAck",
      hasBinaryPayload: false,
      clientActionId,
      action: "stop",
      status: accepted ? "accepted" : "rejected",
      reason: accepted ? null : "turn changed",
      code: accepted ? null : "TURN_MISMATCH",
      token: null,
      backgroundStopTaskIds: [],
    });
  return { chat, state, current, adopt, snapshot, ack };
}

function sentStop(chat: LegacyChatSessionHarness, index: number) {
  const frame = chat.sent.at(index);
  if (frame?.kind !== "stop") throw new Error("Expected an explicit Stop");
  return frame;
}

it("keeps the same handle’s replay pending when the original dispatch cleanup runs", async () => {
  const live = session();
  const stop = stopOpening(seed);
  onTestFinished(() => stop.finish(false));
  live.adopt();
  live.snapshot("first", "same-turn", true);
  const first = sentStop(live.chat, 0);
  live.chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
  expect(hostDispatchIsCurrent(first)).toBe(false);
  // The unsent frame queued its cleanup. Reopen before that microtask runs.
  live.snapshot("first", "same-turn", true);
  const replay = sentStop(live.chat, 1);
  expect(replay.clientActionId).toBe(first.clientActionId);
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(live.chat.sent).toHaveLength(2);
  expect(hostDispatchIsCurrent(replay)).toBe(true);
  live.ack(replay.clientActionId, true);
  expect(live.current().accepted(stop.id)).toBe(true);
});

it("replays an uncertain Stop on a replacement handle and ignores the first handle's cleanup and answer", async () => {
  const first = session();
  const stop = stopOpening(seed);
  onTestFinished(() => stop.finish(false));
  first.adopt();
  first.snapshot("first", "provisional", true);
  const old = sentStop(first.chat, 0);
  expect(hostDispatchIsCurrent(old)).toBe(true);
  const next = session();
  next.snapshot("first", "provisional", true);
  next.adopt();
  const replay = sentStop(next.chat, 0);
  expect(replay.clientActionId).toBe(old.clientActionId);
  expect(hostDispatchIsCurrent(old)).toBe(false);
  first.ack(old.clientActionId, true);
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(hostDispatchIsCurrent(replay)).toBe(true);
  expect(next.current().pendingId).toBe(stop.id);
  expect(next.current().accepted(stop.id)).toBe(false);
  next.ack(replay.clientActionId, false);
  expect(next.chat.sent).toHaveLength(1);
  next.snapshot("first", "provider", true);
  const replacement = sentStop(next.chat, 1);
  expect(replacement.turnId).toBe("provider");
  expect(replacement.clientActionId).not.toBe(old.clientActionId);
  next.ack(replacement.clientActionId, true);
  expect(next.current().accepted(stop.id)).toBe(true);
  next.snapshot("second", "later", true);
  expect(next.current().accepted(stop.id)).toBe(false);
  expect(next.current().pendingId).toBeUndefined();
  expect(next.chat.sent).toHaveLength(2);
});

it.each(["finished", "denied"] as const)(
  "releases a %s first message before the next turn",
  (reason) => {
    const live = session();
    live.adopt();
    live.snapshot(
      reason === "finished" ? null : "first",
      "already-over",
      reason !== "denied",
    );
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
    live.snapshot("second", "successor", true);
    expect(live.chat.sent).toHaveLength(0);
    live.state().stopTurn();
    expect(sentStop(live.chat, 0).turnId).toBe("successor");
  },
);

it("retires the first pending Stop before the second is accepted, even when the old answer arrives last", () => {
  const live = session();
  live.adopt();
  live.snapshot("first", "initial", true);
  const old = sentStop(live.chat, 0);
  live.snapshot("second", "successor", true);
  expect(live.current().pendingId).toBeUndefined();
  live.state().stopTurn();
  const successor = sentStop(live.chat, 1);
  live.ack(successor.clientActionId, true);
  live.ack(old.clientActionId, true);
  expect(live.current().accepted(successor.clientActionId)).toBe(true);
});

function sentThread() {
  const draftId = "thread-draft";
  const target = { ...seed, sentDraftId: draftId };
  showSentDraft({
    ...target,
    draftId,
    content: CONTENT,
    settings: SETTINGS,
    worktreeIntent: null,
  });
  markSentDraftDelivered(draftId);
  const stop = stopOpening(target);
  onTestFinished(() => {
    stop.finish(false);
    useInitialChatHandoffStore.getState().resetForTests();
  });
  const live = session();
  const callbacks = live.chat.callbacks();
  const queue = (present: boolean) => {
    callbacks.onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: address.epicId,
      chatId: address.chatId,
      queue: {
        status: "paused",
        items: present
          ? [
              queuedPrompt({
                messageId: seed.messageId,
                content: CONTENT,
                userId: address.userId,
                status: "pending",
              }),
            ]
          : [],
      },
    });
  };
  const receive = () => stop.follow(live.state(), true);
  const answer = (status: "accepted" | "rejected") => {
    const cancel = live.chat.sent.at(0);
    if (cancel?.kind !== "queueCancel")
      throw new Error("Expected a cancellation");
    callbacks.onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: address.epicId,
      chatId: address.chatId,
      clientActionId: cancel.clientActionId,
      action: "queueCancel",
      status,
      reason: status === "rejected" ? "Already claimed" : null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
  };
  return { ...live, queue, receive, answer, stop };
}

it.each(["receipt", "queue"] as const)(
  "cancels only the appended thread prompt when %s arrives first",
  (first) => {
    const live = sentThread();
    live.snapshot("previous", "turn-a", true);
    if (first === "queue") live.queue(true);
    live.receive();
    if (first === "receipt") live.queue(true);
    live.receive();
    expect(live.chat.sent).toMatchObject([
      { kind: "queueCancel", queueItemId: "queue-first" },
    ]);
    expect(live.state().activeTurn?.turnId).toBe("turn-a");
    live.queue(false);
    live.answer("rejected");
    live.snapshot("first", "turn-b", true);
    expect(live.chat.sent).toMatchObject([
      { kind: "queueCancel" },
      { kind: "stop", turnId: "turn-b" },
    ]);
  },
);

it("cancels the matching paused prompt on an idle destination and never the next message", () => {
  const live = sentThread();
  live.snapshot(null, "unused", true);
  live.receive();
  live.queue(true);
  live.answer("accepted");
  live.snapshot("other", "turn-next", true);
  expect(live.chat.sent).toMatchObject([
    { kind: "queueCancel", queueItemId: "queue-first" },
  ]);
  expect(live.state().heldStop).toBeNull();
  expect(live.stop.queueCancelled).toBe(true);
});

it("lets the running turn keep its own Stop while an appended prompt is cancelled", () => {
  const live = sentThread();
  live.snapshot("other", "turn-a", true);
  live.receive();
  live.queue(true);
  expect(resolvedTurnStatus(live.state(), "running")).toBe("running");
  live.state().stopTurn();
  expect(live.chat.sent).toMatchObject([
    { kind: "queueCancel", queueItemId: "queue-first" },
    { kind: "stop", turnId: "turn-a" },
  ]);
  live.answer("accepted");
  expect(live.stop.queueCancelled).toBe(true);
});

it("releases the press on a new idle baseline after losing a cancel answer", () => {
  const live = sentThread();
  live.snapshot(null, "none", true);
  live.receive();
  live.queue(true);
  live.queue(false);
  expect(live.state().heldStop?.opening).toBe(live.stop);
  live.chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
  live.snapshot(null, "none", true);
  expect(live.state().heldStop).toBeNull();
  expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
  expect(live.stop.queueCancelled).toBe(false);
});

it("rechecks the append after reconnect and ignores an earlier cancel answer", () => {
  const live = sentThread();
  live.snapshot("other", "other-turn", true);
  live.receive();
  live.queue(true);
  live.chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
  live.snapshot("other", "other-turn", true);
  live.queue(true);
  live.answer("accepted");
  live.queue(false);
  live.snapshot("first", "own-turn", true);
  expect(live.chat.sent).toMatchObject([
    { kind: "queueCancel", queueItemId: "queue-first" },
    { kind: "queueCancel", queueItemId: "queue-first" },
    { kind: "stop", turnId: "own-turn" },
  ]);
});

it.each(["still running", "replacement"] as const)(
  "settles a lost draft cancellation once the previous turn ends (%s)",
  async (mode) => {
    const { emitTurnState } = await import("./chat-session-test-support");
    const live = sentThread();
    live.snapshot("other", "previous", true);
    live.receive();
    live.queue(true);
    live.chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
    const next = mode === "replacement" ? session() : live;
    if (next !== live) {
      live.stop.follow(next.state(), true);
      next.snapshot(null, "none", true);
    } else {
      next.snapshot("other", "previous", true);
      emitTurnState(next.chat.callbacks(), address, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
    }
    expect(next.state().heldStop).toBeNull();
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
    expect(live.stop.queueCancelled).toBe(false);
  },
);
