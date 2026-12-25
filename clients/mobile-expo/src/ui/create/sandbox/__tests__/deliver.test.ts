import "../../../../live/__tests__/browser-globals";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { paragraphs, personRecord } from "../../../../live/sample/records";
import { deliver, type Delivery } from "../deliver";
import { openSampleBot } from "./sample-chat";

const message: Delivery = {
  userId: "user-1",
  hostId: "sample",
  kind: "bot",
  settings: chatRunSettingsSchema.parse({
    harnessId: "codex",
    model: "test-model",
    agentMode: "regular",
    reasoningEffort: null,
    permissionMode: "auto",
  }),
  messageId: "message-1",
  clientActionId: "action-1",
};

let sample: Awaited<ReturnType<typeof openSampleBot>>;

beforeEach(async () => {
  vi.useFakeTimers();
  sample = await openSampleBot();
  await vi.advanceTimersByTimeAsync(200);
  assert(sample.thread.session.store.getState().snapshotLoaded);
});

afterEach(async () => {
  sample.thread.close();
  await sample.close();
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

/** A delivery into the sample chat, with the send itself stood in for. */
function start(before: Partial<ChatSessionState>) {
  const { session } = sample.thread;
  const send = vi.fn<ChatSessionState["sendSeededUserMessage"]>(
    ({ messageId, clientActionId }) => ({ messageId, clientActionId }),
  );
  const state = () => session.store.getState();
  const set = (next: Partial<ChatSessionState>) => session.store.setState(next);
  set({
    sendSeededUserMessage: send,
    accessVerdict: { kind: "allowed" },
    accessVerdictEpoch: state().connectionEpoch,
    ...before,
  });
  const subscribe = session.store.subscribe;
  const stopped = vi.fn();
  vi.spyOn(session.store, "subscribe").mockImplementation((listener) => {
    const stop = subscribe(listener);
    return () => {
      stopped();
      stop();
    };
  });
  const abort = new AbortController();
  const onSending = vi.fn();
  const answer = deliver({
    session,
    message,
    content: paragraphs("Hello"),
    name: "Test sandbox",
    signal: abort.signal,
    onSending,
  });
  /** A new connection that has answered. */
  const reconnect = () => {
    const connectionEpoch = state().connectionEpoch + 1;
    set({ connectionEpoch });
    set({ accessVerdictEpoch: connectionEpoch });
  };
  return { answer, send, set, abort, onSending, stopped, reconnect };
}

it("waits for an open connection, a loaded snapshot and allowed access", async () => {
  const run = start({ connectionStatus: "connecting", snapshotLoaded: false });
  run.set({ connectionStatus: "open" });
  run.set({ accessVerdict: { kind: "pending" }, snapshotLoaded: true });
  run.set({ connectionStatus: "reconnecting" });
  run.set({ accessVerdict: { kind: "allowed" } });
  expect(run.send).not.toHaveBeenCalled();
  run.set({ connectionStatus: "open" });
  expect(run.send).toHaveBeenCalledTimes(1);
  expect(run.onSending).toHaveBeenCalledTimes(1);
  run.abort.abort();
  await expect(run.answer).rejects.toBeDefined();
});

it("sends again only on a new connection, under the same ids", async () => {
  const run = start({});
  run.set({});
  expect(run.send).toHaveBeenCalledTimes(1);
  run.reconnect();
  run.set({});
  expect(
    run.send.mock.calls.map(([sent]) => [sent.messageId, sent.clientActionId]),
  ).toEqual([
    ["message-1", "action-1"],
    ["message-1", "action-1"],
  ]);
  run.abort.abort();
  await expect(run.answer).rejects.toBeDefined();
});

const seenAs: readonly (readonly [string, Partial<ChatSessionState>])[] = [
  [
    "accepted",
    {
      acceptedActions: {
        "action-1": {
          clientActionId: "action-1",
          action: "send",
          queueItemId: null,
          checkpointId: null,
          revertArtifacts: null,
          interviewBlockId: null,
          interviewDeliveryRetry: null,
          messageId: "message-1",
          acceptedAt: 1,
          restore: null,
          sender: null,
          settings: null,
          accountContext: null,
          deliveryPolicy: null,
          restoreWorktreeIntent: null,
          displayWorktreeIntent: null,
          connectionEpoch: 0,
          confirmedByHost: true,
        },
      },
    },
  ],
  [
    "in the rows",
    { messages: [personRecord("message-1", 1, paragraphs("Hello"))] },
  ],
  [
    "the delivery",
    {
      messageDelivery: {
        messageId: "message-1",
        revision: 1,
        state: { phase: "pending" },
        worktreeIntent: null,
      },
    },
  ],
];

it.each(seenAs)("is done once the message is %s", async (_name, seen) => {
  const run = start({});
  run.set(seen);
  await expect(run.answer).resolves.toBeNull();
});

it("answers the computer's reason when it refuses", async () => {
  const run = start({});
  run.set({
    errorNotices: [
      {
        code: "REFUSED",
        message: "Not allowed here.",
        severity: "error",
        clientActionId: "action-1",
      },
    ],
  });
  await expect(run.answer).resolves.toBe("Not allowed here.");
});

it("calls a message unconfirmed when the chat closes after it left", async () => {
  const run = start({});
  run.set({
    fatalClose: {
      code: "CLOSED",
      reason: "Chat closed.",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
  await expect(run.answer).resolves.toBe(
    "Delivery unconfirmed. Check the chat before sending again.",
  );
});

it("rejects on abort and stops listening", async () => {
  const run = start({ snapshotLoaded: false });
  const reason = new Error("left");
  run.abort.abort(reason);
  await expect(run.answer).rejects.toBe(reason);
  expect(run.stopped).toHaveBeenCalledTimes(1);
  run.set({ snapshotLoaded: true });
  expect(run.send).not.toHaveBeenCalled();
});
