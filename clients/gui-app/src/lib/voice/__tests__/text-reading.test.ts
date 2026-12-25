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
      said: "a reworded middle and the same end",
      text: "The build finished and every check on the branch is green.",
      pieces: ["The build is done and each check on the branch is green."],
      over: true,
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
  ])("$said: over is $over", ({ text, pieces, over }) => {
    const reading = createTextReading(text);

    for (const piece of pieces) reading.hear(piece);

    expect(reading.isOver()).toBe(over);
  });
});
