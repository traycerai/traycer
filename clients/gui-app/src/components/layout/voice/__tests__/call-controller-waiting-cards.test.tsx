import { act } from "@testing-library/react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  OWNER_ACCESS,
  windowedSnapshotWith,
} from "@/stores/chats/__tests__/request-test-support";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  CALL,
  HOST_ID,
  USER_ID,
  callbacksOf,
  events,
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
import {
  answer,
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
  "is anything pending",
  "hello, what is waiting for me",
])("reads held cards in order when asked %s", async (words) => {
  await openHeld();
  expect(appendedTexts()).toEqual([]);
  await say(words);
  expect(await hear()).toBe(`2 cards are waiting. ${questionReading("r1")}`);
  await answer("number one", picked(["1"], null, true));
  expect(cardActions(bot())).toMatchObject([
    { kind: "requestAnswer", requestId: "r1" },
  ]);
  answerCardAction(bot(), "accepted");
  await soon();
  voiceSays("Sent: Option A.");
  expect(await hear()).toBe(questionReading("r2"));
});

it.each(["what are you waiting for", "I'm waiting on the build", "wait"])(
  "sends ordinary words to the bot: %s",
  async (words) => {
    await openHeld();
    await say(words);
    expect(sentTexts(bot())).toEqual([words]);
    await quiet();
    expect(appendedTexts()).toEqual([]);
  },
);

it("suppresses the reply hold line while two approvals are held", async () => {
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
  expect(appendedTexts()).toEqual([]);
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
    "1 card is waiting. Where. The choices are: 1. Here; 2. There. Which one?",
  );
});

it("keeps held cards quiet when the voice session is replaced", async () => {
  await openHeld();
  act(() => events().onClosed("connection"));
  await settle();
  await quiet();
  expect(appendedTexts()).toEqual([]);
  await say("what is waiting");
  expect(await hear()).toBe(`2 cards are waiting. ${questionReading("r1")}`);
});

it("forwards a request for waiting cards to Tracy", async () => {
  const target = { ...CALL, epicId: assistantTaskIdFor(USER_ID) };
  bot().autoOpen = false;
  await dialLive(target);
  hearVoiceWithLevelDetection();
  const callbacks = callbacksOf(bot());
  const frame = windowedSnapshotWith(
    { epicId: target.epicId, chatId: target.chatId, userId: USER_ID },
    OWNER_ACCESS,
    [question("r1")],
  );
  act(() => {
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        chat: {
          ...frame.snapshot.chat,
          hostId: HOST_ID,
          settings: bot().settings,
        },
      },
    });
  });
  await quiet();
  await say("what's waiting");
  expect(sentTexts(bot())).toEqual(["what's waiting"]);
  expect(appendedTexts()).toEqual([]);
});
