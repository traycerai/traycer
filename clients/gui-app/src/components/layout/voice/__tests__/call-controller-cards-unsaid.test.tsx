import {
  advance,
  appendedTexts,
  cardActions,
  publish,
  say,
  sentTexts,
  setUpCall,
  settle,
  tearDownCall,
  voiceSays,
  world,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_ASKS,
  MIGRATION_READING,
  MIGRATION_READ_BACK,
  answer,
  bot,
  question,
  questionReading,
  raise,
  raiseApproval,
  toolCall,
} from "./call-controller-cards-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

beforeEach(setUpCall);
afterEach(tearDownCall);

const NOT_SENT = "That couldn't be sent. It's still on screen.";
const APPROVAL_ON_SCREEN = "There's something to approve on screen.";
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
    voiceSays(MIGRATION_READ_BACK);
    await advance(20_000);
    await say("yes");

    expect(cardActions(bot())).toMatchObject([
      { decision: { approved: true } },
    ]);
  });

  it.each([
    {
      card: "an approval",
      raised: async () => {
        await raiseApproval(MIGRATION);
        bot().pendingApprovals = [
          MIGRATION,
          toolCall("approval-2", "git status", "git status"),
        ];
        publish(bot());
      },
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
      line: "There's a question for you on screen.",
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
