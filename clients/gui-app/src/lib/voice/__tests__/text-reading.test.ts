import { describe, expect, it } from "vitest";
import { createTextReading } from "../text-reading";

const REVIEW = "The invoice migration is ready for review.";
const TWICE = "All tests passed. Then I shipped it, and all tests passed.";
const WEATHER = "今日はいい天気です。";

describe("createTextReading", () => {
  it.each([
    {
      said: "the text in order, in pieces that cut words",
      text: REVIEW,
      pieces: ["The inv", "oice migra", "tion is ready ", "for rev", "iew."],
      over: true,
    },
    {
      said: "only an ending that also stands earlier in the text",
      text: TWICE,
      pieces: ["All tests passed."],
      over: false,
    },
    {
      said: "the whole text, its ending twice",
      text: TWICE,
      pieces: [
        "All tests passed. Then I shipped it,",
        " and all tests passed.",
      ],
      over: true,
    },
    {
      said: "the symbols spelled out",
      text: "Run rm -rf /tmp/build now.",
      pieces: ["Run rm space dash rf space slash tmp slash build now."],
      over: true,
    },
    {
      said: "a reworded middle, though the end is the same",
      text: "The build finished and every check on the branch is green.",
      pieces: ["The build is done and each check on the branch is green."],
      over: false,
    },
    {
      said: "a reading cut short",
      text: REVIEW,
      pieces: ["The invoice migration is"],
      over: false,
    },
    {
      said: "only the last word",
      text: REVIEW,
      pieces: ["Review."],
      over: false,
    },
    {
      said: "another line before the text",
      text: REVIEW,
      pieces: ["Okay. ", REVIEW],
      over: true,
    },
    {
      said: "an acknowledgement that only sounds like the end",
      text: "Done.",
      pieces: ["One moment."],
      over: false,
    },
    {
      said: "Japanese, read through",
      text: WEATHER,
      pieces: ["今日はいい", "天気です。"],
      over: true,
    },
    {
      said: "Japanese, cut short",
      text: WEATHER,
      pieces: ["今日はいい"],
      over: false,
    },
    {
      said: "straight apostrophes for curly ones",
      text: "It’s done, isn’t it?",
      pieces: ["It's done, isn't it?"],
      over: true,
    },
    {
      said: "curly apostrophes for straight ones",
      text: "It's done, isn't it?",
      pieces: ["It’s done, isn’t it?"],
      over: true,
    },
    {
      said: "okay cut after its first two letters",
      text: "Okay, got it.",
      pieces: ["Ok", "ay, got it."],
      over: true,
    },
    {
      said: "okay for OK, cut after its first two letters",
      text: "OK.",
      pieces: ["Ok", "ay."],
      over: true,
    },
  ])("$said: over is $over", ({ text, pieces, over }) => {
    const reading = createTextReading(text);

    for (const piece of pieces) reading.hear(piece);

    expect(reading.isOver()).toBe(over);
  });

  it("carries a variation selector at the end of a delta into the next one", () => {
    const reading = createTextReading("Done. ❤️Next.");

    reading.hear("Done. ❤️");
    expect(reading.wordsRead()).toBe(1);
    reading.hear("Next.");

    expect(reading.wordsRead()).toBe(2);
    expect(reading.isOver()).toBe(true);
  });

  it.each([
    {
      number: "123, which no words are taken for",
      text: "The release code is 123. One two three.",
      first: "The release code is one two three",
      then: ". One two three.",
      over: false,
    },
    {
      number: "12, read in words",
      text: "The release code is 12. Twelve.",
      first: "The release code is twelve",
      then: ". Twelve.",
      over: true,
    },
  ])(
    "is not over where the end's words first stand for a number: $number",
    ({ text, first, then, over }) => {
      const reading = createTextReading(text);

      reading.hear(first);
      expect(reading.isOver()).toBe(false);
      reading.hear(then);

      expect(reading.isOver()).toBe(over);
    },
  );
});
