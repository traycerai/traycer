import {
  advance,
  appendedTexts,
  botSays,
  cardActions,
  dialLive,
  publish,
  say,
  sentTexts,
  setUpCall,
  settle,
  tearDownCall,
  voiceReads,
  voiceSays,
  world,
  CALL,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_ASKS,
  MIGRATION_READING,
  MIGRATION_READ_BACK,
  SECRET,
  answer,
  bot,
  fieldCard,
  question,
  questionReading,
  raise,
  raiseApproval,
  toolCall,
  holdRequests,
  picked,
  WORDLESS_APPROVAL,
} from "./call-controller-cards-support";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

beforeEach(setUpCall);
afterEach(tearDownCall);

const NOT_SENT = "That couldn't be sent. It's still on screen.";
const APPROVAL_ON_SCREEN = "There's something to approve on screen.";
const QUESTION_ON_SCREEN = "There's a question for you on screen.";
/** How long it is said cannot be told of Korean, and so not whether it was. */
const KOREAN_QUESTION = fieldCard("Where", ["서울", "Busan"]);
const SENT_NOTHING: ReadonlyArray<never> = [];

/** Waits for the voice to be given its `count`th line, and returns it. */
async function lineNumber(count: number): Promise<string> {
  for (let second = 0; second < 30; second += 1) {
    if (appendedTexts().length >= count) break;
    await advance(1_000);
  }
  if (appendedTexts().length < count) {
    throw new Error("the voice was given nothing more");
  }
  return appendedTexts()[count - 1];
}

/** The migration allowed in words; returns the line the voice is then given. */
async function allowTheMigration(): Promise<string> {
  await raiseApproval(MIGRATION);
  voiceSays(await lineNumber(1));
  await answer("let it run", { outcome: "decision", decision: "allow" });
  return lineNumber(2);
}

/** A yes, which the route takes as one to the read-back. */
async function sayYes(): Promise<void> {
  await answer("yes", { outcome: "confirm", yes: true });
}

/** `approval` waiting, and another one after it. */
async function raiseBeforeAnother(approval: ChatApprovalState): Promise<void> {
  await raiseApproval(approval);
  bot().pendingApprovals = [
    approval,
    toolCall("approval-2", "git status", "git status"),
  ];
  publish(bot());
}

describe("a voice that does not say what it is given", () => {
  it.each([
    { then: "the person says nothing", reply: () => Promise.resolve() },
    { then: "the person says yes after each", reply: sayYes },
  ])(
    "says the answer was not sent after three read-backs answered Okay, when $then",
    async ({ reply }) => {
      expect(await allowTheMigration()).toBe(MIGRATION_READ_BACK);
      const after: Array<string> = [];

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        voiceSays("Okay.");
        await reply();
        after.push(await lineNumber(attempt + 2));
      }

      expect(after).toEqual([
        MIGRATION_READ_BACK,
        MIGRATION_READ_BACK,
        NOT_SENT,
      ]);
      expect(cardActions(bot())).toEqual(SENT_NOTHING);
    },
  );

  it("says the answer was not sent after the third yes begun before the read-back was over", async () => {
    expect(await allowTheMigration()).toBe(MIGRATION_READ_BACK);
    const after: Array<string> = [];

    for (let yes = 1; yes <= 3; yes += 1) {
      voiceSays(`Allow: ${MIGRATION_ASKS}`);
      await sayYes();
      voiceSays(" Is that right?");
      after.push(await lineNumber(yes + 2));
    }

    expect(after).toEqual([MIGRATION_READ_BACK, MIGRATION_READ_BACK, NOT_SENT]);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it("takes no yes to a read-back said without its question, and one to it said whole", async () => {
    await allowTheMigration();
    voiceSays(`Allow: ${MIGRATION_ASKS}`);
    await settle();

    await sayYes();
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(await lineNumber(3)).toBe(MIGRATION_READ_BACK);
    await voiceReads(MIGRATION_READ_BACK);
    await advance(20_000);
    await say("yes");

    expect(cardActions(bot())).toMatchObject([
      { decision: { approved: true } },
    ]);
  });

  it.each([
    {
      card: "an approval",
      raised: () => raiseBeforeAnother(MIGRATION),
      reading: MIGRATION_READING,
      partly: `Permission needed: ${MIGRATION_ASKS}`,
      line: APPROVAL_ON_SCREEN,
      next: "Permission needed: git status. Allow or deny?",
    },
    {
      card: "a question",
      raised: () => raise([question("r1"), question("r2")]),
      reading: questionReading("r1"),
      partly: "Which one?",
      line: QUESTION_ON_SCREEN,
      next: questionReading("r2"),
    },
  ])(
    "says where $card is after three readings not said whole, reads the next card, and gives later words to the bot",
    async ({ raised, reading, partly, line, next }) => {
      await raised();
      const given: Array<string> = [];

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        given.push(await lineNumber(attempt));
        voiceSays(partly);
      }
      given.push(await lineNumber(4));
      expect(given).toEqual([reading, reading, reading, line]);
      voiceSays(line);
      expect(await lineNumber(5)).toBe(next);
      expect(cardActions(bot())).toEqual(SENT_NOTHING);
    },
  );

  const ANNOUNCED = [
    {
      card: "a secret",
      raised: () => raise([SECRET, question("r2")]),
      line: "There's a secret to add on screen.",
      partly: "There's a secret",
      next: questionReading("r2"),
    },
    {
      card: "a question",
      raised: () => raise([fieldCard("\u2014", ["Staging"]), question("r2")]),
      line: QUESTION_ON_SCREEN,
      partly: "There's a question",
      next: questionReading("r2"),
    },
    {
      card: "an approval with nothing to say",
      raised: () => raiseBeforeAnother(WORDLESS_APPROVAL),
      line: APPROVAL_ON_SCREEN,
      partly: "There's something",
      next: "Permission needed: git status. Allow or deny?",
    },
    ...[
      { card: "a question with an option in Korean", asked: KOREAN_QUESTION },
      {
        card: "a question with an arrow in an option",
        asked: fieldCard("Move it", ["dev → prod", "Neither"]),
      },
    ].map(({ card, asked }) => ({
      card,
      raised: () => raise([asked, question("r2")]),
      line: QUESTION_ON_SCREEN,
      partly: "There's a question",
      next: questionReading("r2"),
    })),
    {
      card: "an approval described in Korean",
      raised: () =>
        raiseBeforeAnother(toolCall("approval-1", "서울로 옮기기", "x")),
      line: APPROVAL_ON_SCREEN,
      partly: "There's something",
      next: "Permission needed: git status. Allow or deny?",
    },
  ];

  it.each(ANNOUNCED)(
    "announces $card again until it is said whole, and reads the next card once it was said whole",
    async ({ raised, line, partly, next }) => {
      await raised();
      expect(await lineNumber(1)).toBe(line);
      voiceSays(partly);
      expect(await lineNumber(2)).toBe(line);
      // Only where to look, and not what for.
      voiceSays("It's on screen.");
      expect(await lineNumber(3)).toBe(line);
      voiceSays(line);

      expect(await lineNumber(4)).toBe(next);
    },
  );

  it.each(ANNOUNCED)(
    "lets $card go after its third announcement was cut off, and reads the next card",
    async ({ raised, line, partly, next }) => {
      await raised();
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        expect(await lineNumber(attempt)).toBe(line);
        voiceSays(partly);
      }

      expect(await lineNumber(4)).toBe(next);
    },
  );

  it("reads the next reply once a card it only announced was answered on screen", async () => {
    await raise([KOREAN_QUESTION]);
    await voiceReads(await lineNumber(1));

    holdRequests([]);
    botSays(bot(), "m1", "The build passed.");

    expect(await lineNumber(2)).toBe("The build passed.");
    expect(appendedTexts()).toEqual([QUESTION_ON_SCREEN, "The build passed."]);
  });

  it("says at once that an answer it could never hear back was not sent", async () => {
    await raise([fieldCard("Notes", [])]);
    await voiceReads(await lineNumber(1));
    await advance(10_000);

    await answer("서울로 옮겨요", picked([], "서울로 옮겨요", false));

    expect(await lineNumber(2)).toBe(NOT_SENT);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it.each([
    {
      line: APPROVAL_ON_SCREEN,
      raised: () => raiseApproval(MIGRATION),
    },
    {
      line: NOT_SENT,
      raised: async () => {
        await allowTheMigration();
      },
    },
  ])(
    'gives what is said after "$line" to the bot, once, without routing it',
    async ({ raised, line }) => {
      await raised();
      for (let count = 1; (await lineNumber(count)) !== line; count += 1);
      voiceSays(line);
      await advance(20_000);
      const routed = world().answer.mock.calls.length;

      await say("yes");

      expect(sentTexts(bot())).toEqual(["yes"]);
      expect(world().answer).toHaveBeenCalledTimes(routed);
      expect(cardActions(bot())).toEqual(SENT_NOTHING);
    },
  );
});

describe("a voice that is not heard to sound", () => {
  /** A live call whose voice has no detector, with a question raised. */
  async function raiseUnwatched(): Promise<void> {
    await dialLive(CALL);
    holdRequests([question("r1")]);
    await settle();
  }

  it("has a reading it said whole given three times, and then says where the card is", async () => {
    await raiseUnwatched();
    const given: Array<string> = [];

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      given.push(await lineNumber(attempt));
      voiceSays(questionReading("r1"));
    }
    given.push(await lineNumber(4));

    expect(given).toEqual([
      questionReading("r1"),
      questionReading("r1"),
      questionReading("r1"),
      "There's a question for you on screen.",
    ]);
  });

  it("has an exact answer read back, and a yes to that read back again, sending nothing", async () => {
    await raiseUnwatched();
    voiceSays(await lineNumber(1));
    await advance(10_000);

    await answer("number one", picked(["1"], null, true));
    expect(await lineNumber(3)).toBe("Option A. Is that right?");
    voiceSays("Option A. Is that right?");
    await advance(10_000);
    await answer("yes", { outcome: "confirm", yes: true });
    await advance(10_000);

    expect(appendedTexts().slice(3)).toContain("Option A. Is that right?");
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it("counts the reading during which the detector proved itself before the sound", async () => {
    await raiseUnwatched();
    const reading = await lineNumber(1);

    await voiceReads(reading);
    await advance(10_000);
    await answer("number one", picked(["1"], null, true));

    expect(appendedTexts()).toEqual([reading]);
    expect(cardActions(bot())).toHaveLength(1);
  });

  it("counts the second reading when the detector proved itself after the first", async () => {
    await raiseUnwatched();
    const reading = await lineNumber(1);
    voiceSays(reading);
    expect(await lineNumber(2)).toBe(reading);

    await voiceReads(reading);
    await advance(10_000);
    await answer("number one", picked(["1"], null, true));

    expect(cardActions(bot())).toHaveLength(1);
  });
});

describe("a reading with one word left out", () => {
  it("is given again, and no answer is taken to it", async () => {
    await raise([question("r1")]);
    const reading = await lineNumber(1);
    await voiceReads(reading.replace(", recommended", ""));

    expect(await lineNumber(2)).toBe(reading);
    await answer("number one", picked(["1"], null, true));

    expect(await lineNumber(3)).toBe("Option A. Is that right?");
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });
});
