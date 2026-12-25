import { describe, expect, it } from "vitest";
import { isSaidWhole } from "../said-whole";

/** Each row is compared as the start of a line that closes with a question. */
const CLOSING = " Is that right?";

describe("what counts as a text said whole", () => {
  it.each([
    // Letters and digits are one stream.
    ["Read src/readme.md", "Read S R C read me md"],
    // A sign may be said by its name at its place, or left out.
    ["C++", "C plus plus"],
    ["C++", "C"],
    // A number in digits stands for the complete spoken one, both ways.
    ["Allow: sleep 500", "Allow: sleep five hundred"],
    ["Allow: sleep five hundred", "Allow: sleep 500"],
    ["Allow: sleep 1200", "allow sleep twelve hundred"],
    [
      "Send to all 214 customers",
      "Send to all two hundred and fourteen customers",
    ],
    ["Allow: sleep 1,200", "allow sleep 1200"],
    ["Release 2.45", "release two point four five"],
    ["Release 2.45", "release two point forty-five"],
    ["0042.sql", "zero zero four two dot SQL"],
    ["Set it to -5", "set it to minus five"],
    ["Grow by 40%", "Grow by forty percent"],
    // Words before the text are not held against it.
    ["5 replicas", "One moment. Five replicas."],
    ["Production", "Okay.Production."],
    // Another script.
    [
      "来週の月曜日まで発表を延期してください",
      "来週の月曜日まで発表を延期してください。",
    ],
    ["Don’t ship", "Don't ship"],
    // Option numbers in their places.
    [
      "1. Option A; 2. Option B. Which one?",
      "One, option A. Two, option B. Which one?",
    ],
  ])("takes %j as said by %j", (text, transcript) => {
    expect(isSaidWhole(transcript + CLOSING, text + CLOSING)).toBe(true);
  });

  it.each([
    ["Allow: sleep 5", "Allow: sleep five hundred"],
    ["Allow: sleep 5", "Allow: sleep five point five"],
    ["Allow: sleep 5", "Allow: sleep twenty five"],
    ["Force push the release branch", "Push the release branch"],
    [
      "Edit archive/production/customer/export/backups.json",
      "Edit archive/customer/export/backups.json",
    ],
    [
      "1. Option A; 2. Option B. Which one?",
      "2. Option A; 3. Option B. Which one?",
    ],
    ["1. 2 replicas", "12 replicas"],
    // A word added inside, and words in another order.
    ["push main", "push not main"],
    ["push main", "main push"],
    ["5 replicas", "twenty-five replicas"],
    ["5 replicas", "minus five replicas"],
    ["5 replicas", "2.5 replicas"],
    ["Set it to -5", "Set it to five"],
    ["Grow by 40%", "Grow by 40"],
    ["Set it to 40", "Set it to 40%"],
    ["Production", "pre-production"],
    ["Allow: x", "Disallow: x"],
    ["C", "C#"],
    ["0042", "42"],
    ["five", "five hundred"],
    // A "-" that ends a word is a minus.
    ["B+", "B-"],
    ["B", "B-"],
    ["B+", "B -"],
    // A mark that only ends a phrase has no name.
    ["Stop. Go", "Stop dot go"],
    // A number is not said from inside a word.
    ["Plan B 1", "Plan bone"],
  ])("does not take %j as said by %j", (text, transcript) => {
    expect(isSaidWhole(transcript + CLOSING, text + CLOSING)).toBe(false);
  });

  it.each([
    {
      how: "words come before the closing",
      transcript: "Production, I think. Is that right?",
    },
    { how: "the closing is cut off", transcript: "Production. Is that" },
    {
      how: "the closing runs into a longer word",
      transcript: "Production. Is that rightful",
    },
  ])("does not take it as said where $how", ({ transcript }) => {
    expect(isSaidWhole(transcript, `Production.${CLOSING}`)).toBe(false);
  });
});
