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
  readingMs,
  refuseLastLine,
  rejectSend,
  remoteSpeaking,
  runningTurn,
  say,
  sentMessages,
  sentTexts,
  setUpCall,
  startTurn,
  tearDownCall,
  track,
  voiceSays,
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
  holdRequests,
  question,
  questionReading,
  quiet,
  soon,
  toolCall,
} from "./call-controller-cards-support";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CALL_HOLD_DELAY_MS, CALL_HOLD_LINE } from "@/lib/voice/call";
import { READING_PAUSE_MS } from "@/lib/voice/scheduler";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  LEFT_FOR_LATER_LINE,
  LEFT_ON_SCREEN_LINE,
  NOT_SENT_LINE,
} from "@/lib/voice/spoken-card";
import {
  chatFileEditApprovalStateSchema,
  type ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";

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

function storedRequests(): ReadonlyArray<ChatRequest> {
  const session = getChatSessionRegistry().peek(
    CALL.epicId,
    CALL.chatId,
    CALL.hostId,
  );
  if (session === null) throw new Error("Expected chat session");
  return session.store.getState().pendingRequests;
}

/** "later" to the card being read; returns what the voice says to it. */
async function later(): Promise<string> {
  await answer("later", { outcome: "skip" });
  return hear();
}

function timesSaid(line: string): number {
  return appendedTexts().filter((said) => said === line).length;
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
    requests: 0,
  },
  {
    card: "an async request on a running turn",
    arrange: () => {
      bot().focused = true;
      runningBeforeTheCall();
      bot().pendingRequests = [question("r1")];
    },
    requests: 1,
  },
])(
  "says the ordinary hold line on a slow reply beside $card",
  async ({ arrange, requests }) => {
    arrange();
    await goLive();
    expect(storedRequests()).toHaveLength(requests);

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

const READ_WITH_LEAD = `${LEAD} ${MIGRATION_READING}`;

/** A live call with `WORDS` kept behind an approval, which is being read. */
async function keptBehindApproval(): Promise<void> {
  runningBeforeTheCall();
  bot().pendingApprovals = [MIGRATION];
  await goLive();
  await say(WORDS);
}

it.each([
  {
    which: "first reading",
    line: READ_WITH_LEAD,
    arrange: () => keptBehindApproval(),
  },
  {
    which: "on-screen",
    line: ON_SCREEN,
    arrange: async () => {
      runningBeforeTheCall();
      bot().pendingApprovals = [WORDLESS_APPROVAL];
      await goLive();
      await say(WORDS);
    },
  },
  {
    which: "skip",
    line: WILL_HEAR,
    arrange: async () => {
      await keptBehindApproval();
      await hear();
      await answer("later", { outcome: "skip" });
    },
  },
  {
    which: "refused send",
    line: REFUSED,
    arrange: async () => {
      await goLive();
      await say(WORDS);
      rejectSend(bot(), sentMessages(bot())[0]);
    },
  },
])(
  "gives the $which line again after the voice refuses it",
  async ({ arrange, line }) => {
    await arrange();
    await soon();
    expect(appendedTexts().at(-1)).toBe(line);

    refuseLastLine();

    expect(await hear()).toBe(line);
    expect(timesSaid(line)).toBe(2);
  },
);

it("reads the holding card again when its first reading is cut short, and takes the answer", async () => {
  await keptBehindApproval();
  await soon();
  remoteSpeaking(true);
  voiceSays(`${BOT_NAME} can't hear you`);
  await advance(readingMs(BOT_NAME));
  remoteSpeaking(false);
  // Only to the retry's append: a longer wait would use up its attempts unread.
  await advance(READING_PAUSE_MS);
  expect(timesSaid(READ_WITH_LEAD)).toBe(2);

  expect(await hear()).toBe(READ_WITH_LEAD);
  expect(timesSaid(ON_SCREEN)).toBe(0);
  await allow(MIGRATION_READ_BACK);
  expect(cardActions(bot())).toMatchObject([{ approvalId: "approval-1" }]);
});

it.each([
  {
    which: "first reading",
    line: READ_WITH_LEAD,
    arrange: () => keptBehindApproval(),
  },
  {
    which: "on-screen",
    line: ON_SCREEN,
    arrange: async () => {
      runningBeforeTheCall();
      bot().pendingApprovals = [WORDLESS_APPROVAL];
      await goLive();
      await say(WORDS);
    },
  },
  {
    which: "skip",
    line: WILL_HEAR,
    arrange: async () => {
      await keptBehindApproval();
      await hear();
      await answer("later", { outcome: "skip" });
    },
  },
  {
    which: "refused send",
    line: REFUSED,
    arrange: async () => {
      await goLive();
      await say(WORDS);
      rejectSend(bot(), sentMessages(bot())[0]);
    },
  },
])("captions the $which line as it is spoken", async ({ arrange, line }) => {
  await arrange();
  act(() => useVoiceSessionStore.getState().setCaptions(true));

  expect(await hear()).toBe(line);

  expect(useVoiceSessionStore.getState().captionLines).toMatchObject([
    { direction: "output", text: line },
  ]);
});

it("reads a card left for later again, with its lead, once words are kept for it", async () => {
  runningBeforeTheCall();
  bot().pendingApprovals = [MIGRATION];
  await goLive();
  await say("what's waiting");
  await hear();
  expect(await later()).toBe(LEFT_FOR_LATER_LINE);

  await say(WORDS);

  expect(await hear()).toBe(READ_WITH_LEAD);
  expect(sentTexts(bot())).toEqual([]);
});

it("takes the card up again for each later utterance, and answers each later", async () => {
  await keptBehindApproval();
  await hear();
  expect(await later()).toBe(WILL_HEAR);

  await say("and the docs");
  expect(await hear()).toBe(READ_WITH_LEAD);
  expect(await later()).toBe(WILL_HEAR);
  await say("and the tests");
  expect(await hear()).toBe(READ_WITH_LEAD);

  expect(timesSaid(WILL_HEAR)).toBe(2);
  expect(cardActions(bot())).toEqual([]);
  expect(sentTexts(bot())).toEqual([]);
  settledOnHost();
  await quiet();
  expect(sentTexts(bot())).toEqual([WORDS, "and the docs", "and the tests"]);
});

it("reads a card raised and left during the call once the person speaks to the bot", async () => {
  runningBeforeTheCall();
  await goLive();
  bot().pendingApprovals = [MIGRATION];
  publish(bot());
  expect(await hear()).toBe(MIGRATION_READING);
  expect(await later()).toBe(LEFT_FOR_LATER_LINE);

  await say(WORDS);
  expect(await hear()).toBe(READ_WITH_LEAD);
  expect(await later()).toBe(WILL_HEAR);
  await say("and the docs");
  expect(await hear()).toBe(READ_WITH_LEAD);

  expect(sentTexts(bot())).toEqual([]);
  settledOnHost();
  await quiet();
  expect(sentTexts(bot())).toEqual([WORDS, "and the docs"]);
});

it.each(["skip", "later"])(
  "skips a question from before the call on %s, and sends the kept words once it has gone",
  async (word) => {
    runningBeforeTheCall();
    askInterview([
      { question: "Where to?", options: ["Staging", "Production"] },
    ]);
    await goLive();
    await say(WORDS);
    expect(await hear()).toBe(`${LEAD} ${INTERVIEW_READING}`);
    await answer("and the docs", { outcome: "other" });

    await answer(word, { outcome: "skip" });

    expect(cardActions(bot())).toMatchObject([
      {
        kind: "interviewError",
        blockId: "interview-1",
        settlement: { outcome: "skipped" },
      },
    ]);
    answerCardAction(bot(), "accepted");
    expect(await hear()).toBe("Skipped.");
    expect(sentTexts(bot())).toEqual([]);

    settledOnHost();
    await quiet();
    publish(bot());
    await quiet();

    expect(sentTexts(bot())).toEqual([WORDS, "and the docs"]);
  },
);

it.each([
  {
    kind: "an approval",
    arrange: () => {
      bot().pendingApprovals = [MIGRATION];
    },
  },
  {
    kind: "a file edit",
    arrange: () => {
      bot().pendingFileEditApprovals = [
        chatFileEditApprovalStateSchema.parse({
          approvalId: "edit-1",
          toolName: "Edit",
          description: "Update the config",
          paths: ["a.ts"],
          operation: "edit",
          input: null,
          requestedAt: 1,
        }),
      ];
    },
  },
])(
  "sends the words when the turn ends, though $kind stays open",
  async ({ arrange }) => {
    runningBeforeTheCall();
    arrange();
    await goLive();
    await say(WORDS);
    await hear();
    expect(sentTexts(bot())).toEqual([]);

    bot().activeTurn = null;
    publish(bot());
    await quiet();

    expect(sentTexts(bot())).toEqual([WORDS]);
  },
);

it.each([{ left: true }, { left: false }])(
  "never keeps a request to hear what is waiting (card left: $left)",
  async ({ left }) => {
    bot().focused = true;
    runningBeforeTheCall();
    bot().pendingApprovals = [MIGRATION];
    bot().pendingRequests = [question("r1")];
    await goLive();
    await say(WORDS);
    await hear();
    if (left) await later();

    await say("what's waiting");

    expect(await hear()).toContain(MIGRATION_READING);
    await allow(MIGRATION_READ_BACK);
    settledOnHost();
    expect(await hear()).toContain(questionReading("r1"));
    expect(sentTexts(bot())).toEqual([WORDS]);
  },
);

it.each([
  {
    how: "misheard twice",
    leave: async () => {
      await answer("mm", { outcome: "unclear" });
      await hear();
      await answer("mm", { outcome: "unclear" });
      expect(await hear()).toBe(LEFT_ON_SCREEN_LINE);
    },
  },
  {
    how: "its answer was refused",
    leave: async () => {
      await answer("allow", { outcome: "decision", decision: "allow" });
      await hear();
      await say("yes");
      answerCardAction(bot(), "rejected");
      expect(await hear()).toBe(NOT_SENT_LINE);
    },
  },
])(
  "reads a card raised during the call again after it was let go: $how",
  async ({ leave }) => {
    runningBeforeTheCall();
    await goLive();
    bot().pendingApprovals = [MIGRATION];
    publish(bot());
    await hear();
    await leave();

    await say(WORDS);

    expect(await hear()).toBe(READ_WITH_LEAD);
    expect(sentTexts(bot())).toEqual([]);

    await answer("later", { outcome: "skip" });
    await hear();
    await say("what's waiting");
    expect(await hear()).toContain(MIGRATION_READING);
    settledOnHost();
    await quiet();
    expect(sentTexts(bot())).toEqual([WORDS]);
  },
);

it("reads a let-go card for what's waiting with nothing kept", async () => {
  runningBeforeTheCall();
  await goLive();
  bot().pendingApprovals = [MIGRATION];
  publish(bot());
  await hear();
  await answer("mm", { outcome: "unclear" });
  await hear();
  await answer("mm", { outcome: "unclear" });
  await hear();

  await say("what's waiting");

  expect(await hear()).toContain(MIGRATION_READING);
});

it("reads the card being read again for what's waiting while words are kept", async () => {
  await keptBehindApproval();
  await hear();
  await later();
  holdRequests([question("r9")]);
  expect(await hear()).toBe(questionReading("r9"));

  await say("what's waiting");

  expect(await hear()).toBe(questionReading("r9"));
  expect(timesSaid(questionReading("r9"))).toBe(2);
  expect(sentTexts(bot())).toEqual([]);
});

it.each([
  {
    card: "raised during the call",
    reading: questionReading("r1"),
    saidTimes: 2,
    arrange: async () => {
      await goLive();
      holdRequests([question("r1")]);
    },
  },
  {
    card: "asked for from before the call",
    reading: MIGRATION_READING,
    saidTimes: 1,
    arrange: async () => {
      await goLive();
      await say("what's waiting");
    },
  },
])(
  "does not swallow what's waiting while a card $card is being read",
  async ({ arrange, reading, saidTimes }) => {
    runningBeforeTheCall();
    bot().pendingApprovals = [MIGRATION];
    await arrange();
    await hear();

    await answer("what's waiting", { outcome: "repeat" });

    expect(await hear()).toBe(reading);
    expect(timesSaid(reading)).toBe(saidTimes);
    expect(sentTexts(bot())).toEqual([]);
  },
);

it.each([
  {
    how: "later",
    line: WILL_HEAR,
    leave: async () => {
      await answer("later", { outcome: "skip" });
      expect(await hear()).toBe(WILL_HEAR);
    },
  },
  {
    how: "two mishearings",
    line: LEFT_ON_SCREEN_LINE,
    leave: async () => {
      await answer("mm", { outcome: "unclear" });
      await hear();
      await answer("mm", { outcome: "unclear" });
      expect(await hear()).toBe(LEFT_ON_SCREEN_LINE);
    },
  },
])(
  "does not read the card again after $how, when what's waiting came before any chat update",
  async ({ line, leave }) => {
    await keptBehindApproval();
    await hear();
    await say("what's waiting");
    expect(await hear()).toContain(MIGRATION_READING);

    await leave();
    await quiet();

    expect(appendedTexts().at(-1)).toBe(line);
  },
);

it("says the on-screen notice only once more for what's waiting before any chat update", async () => {
  runningBeforeTheCall();
  bot().pendingApprovals = [WORDLESS_APPROVAL];
  await goLive();
  await say(WORDS);
  await soon();
  expect(timesSaid(ON_SCREEN)).toBe(1);

  await say("what's waiting");
  await hear();
  await quiet();

  expect(timesSaid(ON_SCREEN)).toBe(2);
  expect(sentTexts(bot())).toEqual([]);
});

it.each([
  { answered: "is on its way", accepted: false },
  { answered: "was accepted", accepted: true },
])(
  "keeps what's waiting when the holding card's answer on screen $answered",
  async ({ accepted }) => {
    await keptBehindApproval();
    await hear();
    const session = getChatSessionRegistry().peek(
      CALL.epicId,
      CALL.chatId,
      CALL.hostId,
    );
    if (session === null) throw new Error("Expected chat session");
    act(() => {
      session.store
        .getState()
        .approvalDecision("approval-1", { approved: true });
    });
    if (accepted) answerCardAction(bot(), "accepted");

    await say("what's waiting");
    await quiet();
    expect(sentTexts(bot())).toEqual([]);
    if (!accepted) answerCardAction(bot(), "accepted");
    settledOnHost();
    await quiet();

    expect(sentTexts(bot())).toEqual([WORDS, "what's waiting"]);
  },
);
