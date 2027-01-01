/**
 * A card from before the call that holds the bot is read once the person
 * speaks to the bot, and their words go after it is answered.
 */
import {
  BOT_NAME,
  CALL,
  acceptSend,
  advance,
  answerCardAction,
  appendedTexts,
  cardActions,
  dialLive,
  disconnect,
  endCall,
  hearVoiceWithLevelDetection,
  openChat,
  phase,
  publish,
  rejectSend,
  runningTurn,
  say,
  sentMessages,
  sentTexts,
  setUpCall,
  startTurn,
  tearDownCall,
  track,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_READING,
  MIGRATION_READ_BACK,
  WORDLESS_APPROVAL,
  answer,
  askInterview,
  bot,
  hear,
  question,
  quiet,
  toolCall,
} from "./call-controller-cards-support";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CALL_HOLD_DELAY_MS, CALL_HOLD_LINE } from "@/lib/voice/call";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";

const WORDS = "run the tests";
const LEAD = `${BOT_NAME} can't hear you until this is answered.`;
const ON_SCREEN = `Something here needs your answer on screen. ${BOT_NAME} can't hear you until then.`;
const WILL_HEAR = `${BOT_NAME} will hear what you said once this is answered.`;
const REFUSED = "That didn't go through. Please say it again.";
const INTERVIEW_READING =
  "Where to? The choices are: 1. Staging; 2. Production. Which one?";

beforeEach(setUpCall);
afterEach(tearDownCall);

/** A turn that was running before the call, which an approval then holds. */
function runningBeforeTheCall(): void {
  bot().activeTurn = runningTurn("turn-before", "message-before");
}

async function goLive(): Promise<void> {
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
}

/** The host no longer holds any card open. */
function settledOnHost(): void {
  bot().pendingApprovals = [];
  bot().pendingInterviews = [];
  publish(bot());
}

/** Allows the approval being read, through its read-back. */
async function allow(readBack: string): Promise<void> {
  await answer("allow", { outcome: "decision", decision: "allow" });
  expect(await hear()).toBe(readBack);
  await say("yes");
  answerCardAction(bot(), "accepted");
}

function unsentContents(): ReadonlyArray<string> {
  return Object.values(useUnsentMessageStore.getState().messages).map(
    ({ content }) => JSON.stringify(content),
  );
}

it.each([
  {
    card: "an approval with no turn running",
    arrange: () => {
      bot().pendingApprovals = [MIGRATION];
    },
  },
  {
    card: "an async request on a running turn",
    arrange: () => {
      runningBeforeTheCall();
      bot().pendingRequests = [question("r1")];
    },
  },
])(
  "says the ordinary hold line on a slow reply beside $card",
  async ({ arrange }) => {
    arrange();
    await goLive();

    await say(WORDS);
    const [frame] = sentMessages(bot());
    acceptSend(bot(), frame);
    startTurn(bot(), "turn-1", frame);
    await advance(CALL_HOLD_DELAY_MS);

    expect(appendedTexts()).toEqual([CALL_HOLD_LINE]);
  },
);

it("reads nothing at the start of the call", async () => {
  runningBeforeTheCall();
  bot().pendingApprovals = [MIGRATION];
  askInterview([{ question: "Where to?", options: ["Staging", "Production"] }]);
  await goLive();

  await quiet();

  expect(appendedTexts()).toEqual([]);
  expect(sentMessages(bot())).toEqual([]);
});

it("reads a holding approval after the first words, and sends them once when it has gone", async () => {
  runningBeforeTheCall();
  bot().pendingApprovals = [MIGRATION];
  await goLive();

  await say(WORDS);
  expect(await hear()).toBe(`${LEAD} ${MIGRATION_READING}`);
  expect(sentTexts(bot())).toEqual([]);

  await allow(MIGRATION_READ_BACK);
  expect(cardActions(bot())).toMatchObject([{ approvalId: "approval-1" }]);
  await quiet();
  expect(sentTexts(bot())).toEqual([]);

  settledOnHost();
  await quiet();
  publish(bot());
  await quiet();

  expect(sentTexts(bot())).toEqual([WORDS]);
});

it("reads two holding approvals oldest first, with one lead", async () => {
  const newer = {
    ...toolCall("approval-2", "Run checks", "npm test"),
    requestedAt: 5,
  };
  const asks = "Run checks. The command is npm test.";
  runningBeforeTheCall();
  bot().pendingApprovals = [newer, MIGRATION];
  await goLive();

  await say(WORDS);
  expect(await hear()).toBe(
    `${BOT_NAME} can't hear you until two things are answered. ${MIGRATION_READING}`,
  );
  await allow(MIGRATION_READ_BACK);
  bot().pendingApprovals = [newer];
  publish(bot());
  expect(await hear()).toBe(`Permission needed: ${asks} Allow or deny?`);
  expect(sentTexts(bot())).toEqual([]);

  await allow(`Allow: ${asks} Is that right?`);
  settledOnHost();
  await quiet();

  expect(cardActions(bot())).toMatchObject([
    { approvalId: "approval-1" },
    { approvalId: "approval-2" },
  ]);
  expect(sentTexts(bot())).toEqual([WORDS]);
});

it("names a holding card it may not answer, without reading it", async () => {
  runningBeforeTheCall();
  bot().pendingApprovals = [WORDLESS_APPROVAL];
  await goLive();

  await say(WORDS);

  expect(await hear()).toBe(ON_SCREEN);
  expect(appendedTexts()).toEqual([ON_SCREEN]);
  expect(cardActions(bot())).toEqual([]);
  expect(sentTexts(bot())).toEqual([]);

  settledOnHost();
  await quiet();

  expect(sentTexts(bot())).toEqual([WORDS]);
});

it.each(["skip", "later"])(
  "keeps the words, in order, after %s on a holding card",
  async (word) => {
    runningBeforeTheCall();
    bot().pendingApprovals = [MIGRATION];
    await goLive();
    await say(WORDS);
    await hear();

    await answer(word, { outcome: "skip" });
    expect(await hear()).toBe(WILL_HEAR);
    await say("and the docs");
    await quiet();

    expect(cardActions(bot())).toEqual([]);
    expect(sentTexts(bot())).toEqual([]);
    expect(appendedTexts().filter((line) => line === WILL_HEAR)).toHaveLength(
      1,
    );

    settledOnHost();
    await quiet();

    expect(sentTexts(bot())).toEqual([WORDS, "and the docs"]);
  },
);

it("reads a detached interview and keeps the call open", async () => {
  askInterview([{ question: "Where to?", options: ["Staging", "Production"] }]);
  await goLive();

  await say(WORDS);

  expect(await hear()).toBe(`${LEAD} ${INTERVIEW_READING}`);
  expect(sentMessages(bot())).toEqual([]);
  expect(phase()).toBe("live");
});

it("says a refused send did not go through and stays on the call", async () => {
  askInterview([{ question: "Where to?", options: ["Staging", "Production"] }]);
  await goLive();
  await say(WORDS);
  await hear();
  settledOnHost();
  await quiet();
  const [frame] = sentMessages(bot());

  rejectSend(bot(), frame);

  expect(await hear()).toBe(REFUSED);
  expect(appendedTexts().filter((line) => line === REFUSED)).toHaveLength(1);
  expect(Object.keys(useUnsentMessageStore.getState().messages)).toEqual([
    frame.messageId,
  ]);
  expect(track.enabled).toBe(true);
  expect(phase()).toBe("live");
});

it.each([{ chatIs: "connected" }, { chatIs: "reconnecting" }])(
  "leaves words still kept when the call ends as Not sent for a manual retry, with the chat $chatIs",
  async ({ chatIs }) => {
    runningBeforeTheCall();
    bot().pendingApprovals = [WORDLESS_APPROVAL];
    await goLive();
    await say(WORDS);
    await hear();
    await say("and the docs");
    if (chatIs === "reconnecting") disconnect(bot());

    await endCall();
    openChat(bot());
    await quiet();

    expect(sentMessages(bot())).toEqual([]);
    expect(unsentContents()).toEqual([
      expect.stringContaining(WORDS),
      expect.stringContaining("and the docs"),
    ]);
  },
);

it("reads a card raised after the host took the words as a new one", async () => {
  await goLive();
  await say(WORDS);
  const [frame] = sentMessages(bot());
  acceptSend(bot(), frame);
  startTurn(bot(), "turn-1", frame);

  bot().pendingApprovals = [MIGRATION];
  publish(bot());

  expect(await hear()).toBe(MIGRATION_READING);
  expect(sentTexts(bot())).toEqual([WORDS]);
});

it("takes nothing up on a stream older than chat.subscribe@1.54", async () => {
  bot().requestsSupported = false;
  runningBeforeTheCall();
  bot().pendingApprovals = [MIGRATION];
  await goLive();

  await say(WORDS);

  expect(sentTexts(bot())).toEqual([WORDS]);
  expect(appendedTexts()).toEqual([]);
});
