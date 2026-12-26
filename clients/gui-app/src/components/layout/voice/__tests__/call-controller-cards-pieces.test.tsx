import {
  advance,
  appendedTexts,
  cardActions,
  events,
  settle,
  setUpCall,
  tearDownCall,
  voiceReads,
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
import { OUTPUT_HANGOVER_MS } from "@/lib/voice/scheduler";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];
const JAPANESE = "来週の月曜日まで発表を延期してください。".repeat(14);
/** A question too long for one append. */
const LONG_QUESTION = fieldCard(JAPANESE, [JAPANESE, "Staging"]);

/** The long question raised: the first piece of its reading, the only one given. */
async function firstPiece(): Promise<string> {
  await raise([LONG_QUESTION]);
  await soon();
  expect(appendedTexts()).toHaveLength(1);
  return appendedTexts()[0];
}

/** The voice reads each line from the `from`th on, until it is given no more. */
async function readsFrom(from: number): Promise<ReadonlyArray<string>> {
  for (let at = from; at < appendedTexts().length; at += 1) {
    await voiceReads(appendedTexts()[at]);
    await advance(OUTPUT_HANGOVER_MS);
  }
  return appendedTexts().slice(from);
}

function refuseLast(): void {
  act(() => events().onAppendRefused(`append-${appendedTexts().length}`));
}

async function answerFirst(): Promise<void> {
  await answer("number one", picked(["1"], null, true));
}

describe("a reading too long for one append", () => {
  it("is heard once all its pieces were said, and answered once", async () => {
    await firstPiece();

    expect(await readsFrom(0)).toHaveLength(2);
    await quiet();
    expect(appendedTexts()).toHaveLength(2);
    await answerFirst();

    expect(cardActions(bot())).toHaveLength(1);
  });

  it("is given again whole when a word of its second piece was left out", async () => {
    const first = await firstPiece();
    await voiceReads(first);
    await advance(OUTPUT_HANGOVER_MS);
    const second = appendedTexts()[1];
    expect(second).toContain("Staging");

    await voiceReads(second.replace("Staging", ""));
    await quiet();
    await answerFirst();

    expect(appendedTexts()[2]).toBe(first);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });
});

describe("a text the vendor refuses", () => {
  it("goes again in smaller pieces in its place, and is heard after the last", async () => {
    const first = await firstPiece();

    refuseLast();
    await soon();
    const again = await readsFrom(1);
    await quiet();
    await answerFirst();

    const letters = (text: string): string => text.replace(/\s/g, "");
    const halves = again.slice(0, -1);
    expect(halves.length).toBeGreaterThan(1);
    expect(letters(halves.join(""))).toBe(letters(first));
    expect(again.at(-1)).toContain("Staging");
    expect(cardActions(bot())).toHaveLength(1);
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
