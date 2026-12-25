import {
  advance,
  appendedTexts,
  cardActions,
  events,
  remoteSpeaking,
  settle,
  setUpCall,
  tearDownCall,
  voiceReads,
  voiceSays,
} from "./call-controller-harness";
import {
  answer,
  bot,
  fieldCard,
  picked,
  question,
  quiet,
  raise,
  soon,
} from "./call-controller-cards-support";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { leastSoundMs } from "@/lib/voice/scheduler";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];
const JAPANESE = "来週の月曜日まで発表を延期してください。".repeat(14);
/** A question too long for one append. */
const LONG_QUESTION = fieldCard(JAPANESE, [JAPANESE, "Staging"]);

/** The long question raised: the pieces its reading went to the voice in. */
async function pieces(): Promise<ReadonlyArray<string>> {
  await raise([LONG_QUESTION]);
  await soon();
  return appendedTexts();
}

function refuseLast(): void {
  act(() => events().onAppendRefused(`append-${appendedTexts().length}`));
}

/** The voice says `piece` with the sound it takes, its words ending with it. */
async function sounds(piece: string): Promise<void> {
  remoteSpeaking(true);
  await advance(leastSoundMs(piece) + 500);
  voiceSays(piece);
  remoteSpeaking(false);
}

async function answerFirst(): Promise<void> {
  await answer("number one", picked(["1"], null, true));
}

describe("a reading too long for one append", () => {
  it("is heard once all its pieces were said, and answered once", async () => {
    const given = await pieces();
    expect(given).toHaveLength(2);

    await voiceReads(given.join(" "));
    await quiet();
    expect(appendedTexts()).toHaveLength(2);
    await answerFirst();

    expect(cardActions(bot())).toHaveLength(1);
  });

  it("spends nothing on a pause of 2.9 s between its pieces", async () => {
    const [first, second] = await pieces();

    await sounds(first);
    await advance(2_900);
    expect(appendedTexts()).toHaveLength(2);
    await sounds(second);
    await quiet();
    await answerFirst();

    expect(appendedTexts()).toHaveLength(2);
    expect(cardActions(bot())).toHaveLength(1);
  });

  it("is given again whole when a word of its second piece was left out", async () => {
    const [first, second] = await pieces();
    const whole = `${first} ${second}`;

    await voiceReads(whole.replace("Staging", ""));
    await quiet();

    expect(appendedTexts().slice(2).join(" ")).toContain("Staging");
    expect(appendedTexts()[2].startsWith(first.slice(0, 40))).toBe(true);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });
});

describe("a text the vendor refuses", () => {
  it("is not heard, whatever was said, and is given again whole in smaller pieces", async () => {
    const given = await pieces();
    const whole = given.join(" ");

    refuseLast();
    await voiceReads(whole);
    await soon();

    const again = appendedTexts().slice(given.length);
    expect(again.length).toBeGreaterThan(given.length);
    const letters = (text: string): string => text.replace(/\s/g, "");
    expect(letters(again.join(""))).toBe(letters(whole));
  });

  it("ends in the on-screen line after three refusals", async () => {
    await raise([question("r1")]);
    await soon();

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      refuseLast();
      await soon();
    }

    expect(appendedTexts()).toHaveLength(4);
    expect(appendedTexts().at(-1)).toBe(
      "There's a question for you on screen.",
    );
  });

  it("takes no yes to a read-back that was refused", async () => {
    await raise([question("r1")]);
    await soon();
    await answerFirst();
    await soon();
    const readBack = appendedTexts().at(-1);
    expect(readBack).toBe("Option A. Is that right?");

    refuseLast();
    await settle();
    await answer("yes", { outcome: "confirm", yes: true });
    await soon();

    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(appendedTexts().filter((line) => line === readBack).length).toBe(3);
  });
});
