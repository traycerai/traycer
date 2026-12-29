import {
  CALL,
  HOST_ID,
  USER_ID,
  callbacksOf,
  focusedSnapshotOf,
  runningTurn,
  userRow,
  botSays,
  remoteSpeaking,
  readingMs,
  speak,
  utteranceCloses,
  publish,
  refuseLastLine,
  events,
  endCall,
  endTurn,
  hearVoiceWithLevelDetection,
  settle,
  advance,
  acceptSend,
  sentMessages,
  startTurn,
  answerCardAction,
  appendedTexts,
  cardActions,
  dialLive,
  say,
  sentTexts,
  setUpCall,
  tearDownCall,
  voiceSays,
} from "./call-controller-harness";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { act } from "@testing-library/react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  OWNER_ACCESS,
  windowedSnapshotWith,
  permissionRequest,
} from "@/stores/chats/__tests__/request-test-support";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  answer,
  askInterview,
  bot,
  fieldCard,
  MIGRATION,
  toolCall,
  hear,
  holdRequests,
  openHolding,
  picked,
  question,
  questionReading,
  quiet,
  soon,
} from "./call-controller-cards-support";
import { CALL_HOLD_DELAY_MS } from "@/lib/voice/call";

beforeEach(setUpCall);
afterEach(tearDownCall);

async function openHeld(): Promise<void> {
  bot().autoOpen = false;
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  openHolding([question("r1"), question("r2")]);
  await quiet();
}

it.each([
  "what's waiting",
  "what's waiting on me",
  "would you read my cards, please",
  "is anything pending",
  "hello, what is waiting for me",
])("reads held cards in order when asked %s", async (words) => {
  await openHeld();
  expect(appendedTexts()).toEqual([]);
  await say(words);
  expect(await hear()).toBe(`Two things are waiting. ${questionReading("r1")}`);
  await answer("number one", picked(["1"], null, true));
  expect(cardActions(bot())).toMatchObject([
    { kind: "requestAnswer", requestId: "r1" },
  ]);
  answerCardAction(bot(), "accepted");
  await soon();
  voiceSays("Sent: Option A.");
  expect(await hear()).toBe(questionReading("r2"));
});

it.each([
  "what do you need",
  "what are you waiting for",
  "I'm waiting on the build",
  "wait",
  "go through them",
  "read them out",
  "what's open",
])("sends ordinary words to the bot: %s", async (words) => {
  await openHeld();
  await say(words);
  expect(sentTexts(bot())).toEqual([words]);
  await quiet();
  expect(appendedTexts()).toEqual([]);
});

it.each([
  {
    held: true,
    line: "Something is waiting for your answer. Say what's waiting to hear it.",
  },
  { held: false, line: "Still working on it." },
])("uses the reply hold line for held=$held", async ({ held, line }) => {
  if (held)
    bot().pendingApprovals = [
      MIGRATION,
      toolCall("approval-2", "Run checks", "npm test"),
    ];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await say("run the tests");
  const [frame] = sentMessages(bot());
  acceptSend(bot(), frame);
  startTurn(bot(), "turn-1", frame);
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).toEqual([line]);
});

it("gives the waiting hint once per call and resets it on the next call", async () => {
  const hint =
    "Something is waiting for your answer. Say what's waiting to hear it.";
  bot().pendingApprovals = [
    MIGRATION,
    toolCall("approval-2", "Run checks", "npm test"),
  ];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();

  await say("run the tests");
  const first = sentMessages(bot())[0];
  acceptSend(bot(), first);
  startTurn(bot(), "turn-1", first);
  await advance(CALL_HOLD_DELAY_MS);
  expect(await hear()).toBe(hint);
  endTurn(bot(), "turn-1", first.messageId, "stopped");
  await settle();

  await say("check the build");
  const second = sentMessages(bot())[1];
  acceptSend(bot(), second);
  startTurn(bot(), "turn-2", second);
  await advance(CALL_HOLD_DELAY_MS);
  expect(await hear()).toBe("Still working on it.");
  expect(appendedTexts()).toEqual([hint, "Still working on it."]);
  endTurn(bot(), "turn-2", second.messageId, "stopped");
  await settle();
  await endCall();

  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await say("check again");
  const third = sentMessages(bot())[2];
  acceptSend(bot(), third);
  startTurn(bot(), "turn-3", third);
  await advance(CALL_HOLD_DELAY_MS);
  expect(await hear()).toBe(hint);
});

it("finishes an in-flight hint before the reply and uses the ordinary line next time", async () => {
  const hint =
    "Something is waiting for your answer. Say what's waiting to hear it.";
  bot().pendingApprovals = [MIGRATION];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await say("run the tests");
  const first = sentMessages(bot())[0];
  acceptSend(bot(), first);
  startTurn(bot(), "turn-1", first);
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).toEqual([hint]);
  remoteSpeaking(true);
  voiceSays("Something is waiting");
  botSays(bot(), "reply-1", "The tests passed.");
  await settle();
  expect(appendedTexts()).toEqual([hint]);
  voiceSays(" for your answer. Say what's waiting to hear it.");
  await advance(readingMs(hint));
  remoteSpeaking(false);
  await hear();
  expect(appendedTexts()).toEqual([hint, "The tests passed."]);
  endTurn(bot(), "turn-1", first.messageId, "stopped");
  await settle();
  await say("check the build");
  const second = sentMessages(bot())[1];
  acceptSend(bot(), second);
  startTurn(bot(), "turn-2", second);
  await advance(CALL_HOLD_DELAY_MS);
  await soon();
  expect(appendedTexts()).toEqual([
    hint,
    "The tests passed.",
    "Still working on it.",
  ]);
});

it("keeps a withdrawn queued hint available for the next slow reply", async () => {
  const hint =
    "Something is waiting for your answer. Say what's waiting to hear it.";
  bot().pendingApprovals = [
    MIGRATION,
    toolCall("approval-2", "Run checks", "npm test"),
  ];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await say("run the tests");
  const first = sentMessages(bot())[0];
  acceptSend(bot(), first);
  startTurn(bot(), "turn-1", first);
  remoteSpeaking(true);
  voiceSays("Earlier speech is still playing.");
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).not.toContain(hint);
  botSays(bot(), "reply-1", "The tests passed.");
  await settle();
  remoteSpeaking(false);
  expect(await hear()).toBe("The tests passed.");
  expect(appendedTexts()).not.toContain(hint);
  endTurn(bot(), "turn-1", first.messageId, "stopped");
  await settle();
  await say("check the build");
  const second = sentMessages(bot())[1];
  acceptSend(bot(), second);
  startTurn(bot(), "turn-2", second);
  await advance(CALL_HOLD_DELAY_MS);
  expect(await hear()).toBe(hint);
});

it("replaces a queued hint with the ordinary hold line when the held approval settles", async () => {
  bot().pendingApprovals = [MIGRATION];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await say("run the tests");
  const [frame] = sentMessages(bot());
  acceptSend(bot(), frame);
  startTurn(bot(), "turn-1", frame);
  remoteSpeaking(true);
  voiceSays("Earlier speech is still playing.");
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).toEqual([]);
  bot().pendingApprovals = [];
  publish(bot());
  remoteSpeaking(false);
  await advance(1_000);
  expect(appendedTexts()).toEqual(["Still working on it."]);
});

it("replaces the queued hint when the chat goes away as the caller speaks", async () => {
  bot().pendingApprovals = [MIGRATION];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await say("run the tests");
  const [frame] = sentMessages(bot());
  acceptSend(bot(), frame);
  startTurn(bot(), "turn-1", frame);
  remoteSpeaking(true);
  voiceSays("Earlier speech is still playing.");
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).toEqual([]);
  speak("check the build");
  act(() =>
    callbacksOf(bot()).onConnectionStatus("reconnecting", null, null, "held"),
  );
  voiceSays("Okay.");
  await utteranceCloses();
  remoteSpeaking(false);
  await advance(1_000);
  expect(appendedTexts()).toEqual(["Still working on it."]);
  expect(sentTexts(bot())).toEqual(["run the tests"]);
});

it("offers the hint again after the voice refuses it", async () => {
  const hint =
    "Something is waiting for your answer. Say what's waiting to hear it.";
  bot().pendingApprovals = [MIGRATION];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await say("run the tests");
  const first = sentMessages(bot())[0];
  acceptSend(bot(), first);
  startTurn(bot(), "turn-1", first);
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).toEqual([hint]);
  refuseLastLine();
  endTurn(bot(), "turn-1", first.messageId, "stopped");
  await settle();
  await say("check the build");
  const second = sentMessages(bot())[1];
  acceptSend(bot(), second);
  startTurn(bot(), "turn-2", second);
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).toEqual([hint, hint]);
});

it("keeps an older interview held when its transcript arrives after the snapshot", async () => {
  bot().pendingInterviews = [{ blockId: "interview-1", requestedAt: 1 }];
  bot().pendingApprovals = [{ ...MIGRATION, requestedAt: 5 }];
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  await quiet();
  expect(appendedTexts()).toEqual([]);
  askInterview([{ question: "Where to?", options: ["Staging", "Production"] }]);
  publish(bot());
  await quiet();
  expect(appendedTexts()).toEqual([]);
  await say("what's waiting");
  expect(await hear()).toBe(
    "Two things are waiting. Where to? The choices are: 1. Staging; 2. Production. Which one?",
  );
});

it("reads a new card while earlier cards stay held", async () => {
  await openHeld();
  holdRequests([question("r1"), question("r2"), question("r3")]);
  expect(await hear()).toBe(questionReading("r3"));
  await answer("number one", picked(["1"], null, true));
  expect(cardActions(bot())).toMatchObject([
    { kind: "requestAnswer", requestId: "r3" },
  ]);
  answerCardAction(bot(), "accepted");
  expect(await hear()).toBe("Sent: Option A.");
  await quiet();
  expect(appendedTexts()).toEqual([questionReading("r3"), "Sent: Option A."]);
});

it("drops a settled card and reads the changed held card on request", async () => {
  await openHeld();
  openHolding([fieldCard("Where", ["Here", "There"])]);
  await quiet();
  expect(appendedTexts()).toEqual([]);
  await say("what's waiting");
  expect(await hear()).toBe(
    "One thing is waiting. Where. The choices are: 1. Here; 2. There. Which one?",
  );
});

function retainStream(): void {
  act(() => {
    callbacksOf(bot()).onConnectionStatus("reconnecting", null, null, "held");
    callbacksOf(bot()).onConnectionStatus("open", null, null, "continued");
  });
}

it("keeps held cards quiet across a retained stream reconnect", async () => {
  await openHeld();
  retainStream();
  await quiet();
  expect(appendedTexts()).toEqual([]);
});

it("keeps a held card after a screen answer is rejected", async () => {
  await openHeld();
  const session = getChatSessionRegistry().peek(
    CALL.epicId,
    CALL.chatId,
    CALL.hostId,
  );
  if (session === null) throw new Error("Expected chat session");
  act(() => {
    session.store.getState().requestAnswer("r1", null);
  });
  answerCardAction(bot(), "rejected");
  await quiet();
  expect(appendedTexts()).toEqual([]);
  await say("what's waiting");
  expect(await hear()).toBe(`Two things are waiting. ${questionReading("r1")}`);
});

it("takes the answer after a retained stream reconnect without reading again", async () => {
  await openHeld();
  holdRequests([question("r1"), question("r2"), question("r3")]);
  expect(await hear()).toBe(questionReading("r3"));
  retainStream();
  await quiet();
  expect(appendedTexts()).toEqual([questionReading("r3")]);
  await answer("number one", picked(["1"], null, true));
  expect(cardActions(bot())).toMatchObject([
    { kind: "requestAnswer", requestId: "r3" },
  ]);
});

it("keeps held cards quiet when the voice session is replaced", async () => {
  await openHeld();
  act(() => events().onClosed("connection"));
  await settle();
  await quiet();
  expect(appendedTexts()).toEqual([]);
  await say("what is waiting");
  expect(await hear()).toBe(`Two things are waiting. ${questionReading("r1")}`);
});

const TRACY = { ...CALL, epicId: assistantTaskIdFor(USER_ID) };

async function openTracy(requests: ReadonlyArray<ChatRequest>): Promise<void> {
  bot().autoOpen = false;
  await dialLive(TRACY);
  hearVoiceWithLevelDetection();
  const callbacks = callbacksOf(bot());
  const frame = windowedSnapshotWith(
    { epicId: TRACY.epicId, chatId: TRACY.chatId, userId: USER_ID },
    OWNER_ACCESS,
    requests,
  );
  act(() => {
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        pendingApprovals: [...bot().pendingApprovals],
        chat: {
          ...frame.snapshot.chat,
          hostId: HOST_ID,
          settings: bot().settings,
        },
      },
    });
  });
}

it("forwards a request for waiting cards to Tracy", async () => {
  await openTracy([question("r1")]);
  await quiet();
  await say("what's waiting");
  expect(sentTexts(bot())).toEqual(["what's waiting"]);
  expect(appendedTexts()).toEqual([]);
});

it("uses the ordinary hold line for Tracy with a held approval", async () => {
  bot().pendingApprovals = [MIGRATION];
  await openTracy([]);
  await say("run the tests");
  const [frame] = sentMessages(bot());
  const server = bot();
  const callbacks = callbacksOf(server);
  server.messages = [...server.messages, userRow(frame)];
  server.activeTurn = runningTurn("turn-tracy", frame.messageId);
  act(() => {
    callbacks.onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: TRACY.epicId,
      chatId: TRACY.chatId,
      clientActionId: frame.clientActionId,
      action: "send",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
    callbacks.onWindowedSnapshot({
      ...focusedSnapshotOf(server),
      epicId: TRACY.epicId,
    });
  });
  const session = getChatSessionRegistry().peek(
    TRACY.epicId,
    TRACY.chatId,
    TRACY.hostId,
  );
  if (session === null) throw new Error("Expected Tracy chat session");
  expect(session.store.getState().pendingApprovals).toHaveLength(1);
  expect(session.store.getState().activeTurn?.userMessageId).toBe(
    frame.messageId,
  );
  await advance(CALL_HOLD_DELAY_MS);
  expect(appendedTexts()).toEqual(["Still working on it."]);
});

it.each(["what are my open questions", "what are my choices"])(
  "repeats Tracy's active confirm for %s",
  async (words) => {
    await openTracy([]);
    act(() => {
      callbacksOf(bot()).onRequestFrame({
        kind: "requestOpened",
        hasBinaryPayload: false,
        epicId: TRACY.epicId,
        chatId: TRACY.chatId,
        request: permissionRequest("p1", {}),
      });
    });
    const reading = await hear();
    await answer(words, { outcome: "repeat" });
    expect(await hear()).toBe(reading);
    expect(sentTexts(bot())).toEqual([]);
  },
);
