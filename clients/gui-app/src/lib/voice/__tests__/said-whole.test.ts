import { describe, expect, it } from "vitest";
import { aroundWhole, type MayPrecede } from "../said-whole";

/** Each row is compared as the start of a line that closes with a question. */
const CLOSING = " Is that right?";
const LINES: ReadonlyArray<string> = ["Okay.", "One moment.", "Got it."];
const AT_FIRST: MayPrecede = { lines: LINES, text: "" };

function isSaid(transcript: string, text: string, before: string): boolean {
  const mayPrecede = { ...AT_FIRST, text: before };
  return aroundWhole(transcript, text, mayPrecede) !== null;
}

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
    ["gain=-5", "gain equals minus five"],
    ["gain=-5", "gain equals negative five"],
    ["UTC-5", "UTC minus five"],
    ["x \u22125", "x minus five"],
    ["depth=.5", "depth point five"],
    ["<5 errors", "less than five errors"],
    ["<= 5", "at most five"],
    ["status !=5", "status is not five"],
    ["~5 minutes", "about five minutes"],
    ["1/2", "one slash two"],
    // A long dash is never a minus.
    ["x \u20145", "x five"],
    ["Grow by 40%", "Grow by forty percent"],
    ["40°", "forty degrees"],
    // Lines the voice acknowledges with may stand in front.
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
    // A "-" between a word and a number can be a hyphen, and of a full date.
    ["TICKET-123", "ticket 123"],
    ["gpt-4", "gpt four"],
    ["covid-19", "covid nineteen"],
    ["2026-12-25", "2026 12 25"],
    ["Small - 2 CPUs", "Small, two CPUs"],
    ["Small - 2 CPUs", "Small - 2 CPUs"],
    // Elsewhere it is a minus, and is said.
    ["1e-5", "one e minus five"],
    ["n-1", "n minus one"],
    ["GMT-5", "gmt minus five"],
    ["5-3", "five minus three"],
    ["x - 5", "x minus five"],
    ["Adjust by -$500", "Adjust by minus five hundred dollars"],
    ["Adjust by -$500", "Adjust by -$500"],
    ["Adjust by $-500", "Adjust by negative five hundred dollars"],
    ["Set gain to -.5", "Set gain to minus point five"],
    // An amount goes before its currency.
    ["Pay $500", "Pay five hundred dollars"],
    ["Pay $1", "Pay one dollar"],
    ["Pay €1,000", "Pay one thousand euros"],
    ["Pay £2.50", "Pay two point five zero pounds"],
    ["Pay 1,275,350 dollars", "Pay 1,275,350 dollars"],
    ["Small - $500", "Small, five hundred dollars"],
    ["Wait \u2013 5 replicas", "Wait, five replicas"],
    ["10\u201320 seats", "ten twenty seats"],
    // Nor is the "-" of a flag or at the end of a word.
    ["Run it with --force", "run it with force"],
    ["--depth=5", "depth equals 5"],
    ["B-", "B"],
  ])("takes %j as said by %j", (text, transcript) => {
    expect(isSaid(transcript + CLOSING, text + CLOSING, "")).toBe(true);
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
    ["gain=-5", "gain equals five"],
    ["gain=-5", "gain equals dash five"],
    ["UTC-5", "UTC five"],
    ["x \u22125", "x five"],
    ["x - 5", "x five"],
    ["depth=.5", "depth five"],
    ["<5 errors", "five errors"],
    ["<= 5", "five"],
    ["status !=5", "status equals five"],
    ["~5 minutes", "five minutes"],
    ["1/2", "one two"],
    ["10^5", "ten five"],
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
    // Not a hyphen: no date, a letter of one, a zone, a space before only.
    ["2026-13-25", "2026 13 25"],
    ["1e-5", "one e five"],
    ["x-1", "x one"],
    ["GMT-5", "gmt five"],
    ["5-3", "five three"],
    ["Plan B - 3 seats", "Plan B, 3 seats"],
    ["10 - 5", "ten five"],
    ["= - 5", "equals five"],
    ["- 5", "five"],
    ["x -5", "x five"],
    ["Small -2 CPUs", "small 2 CPUs"],
    ["UTC - 5", "UTC five"],
    ["x \u2212 5", "x five"],
    ["gain\u22125", "gain five"],
    ["Set gain to -.5", "Set gain to point five"],
    ["Set gain to \u2212.5", "Set gain to point five"],
    ["Adjust by -$500", "Adjust by $500"],
    ["Adjust by -$500", "Adjust by five hundred dollars"],
    ["Pay -€1,000", "Pay one thousand euros"],
    ["Pay $500", "Pay five hundred"],
    ["Pay $500", "Pay five hundred euros"],
    ["Pay $500", "Pay $5"],
    ["Pay $5", "Pay five dollar"],
  ])("does not take %j as said by %j", (text, transcript) => {
    expect(isSaid(transcript + CLOSING, text + CLOSING, "")).toBe(false);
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
    expect(isSaid(transcript, `Production.${CLOSING}`, "")).toBe(false);
  });
});

describe("what may stand after a text", () => {
  const TEXT = `Production.${CLOSING}`;

  it.each([
    { after: " Okay.", isTaken: true },
    { after: " Okay", isTaken: true },
    { after: " Okay. Got it.", isTaken: true },
    { after: " Sorry, I mean Staging.", isTaken: false },
    { after: " Okay, Staging.", isTaken: false },
    { after: ` ${TEXT}`, isTaken: false },
    { after: " Mm.", isTaken: false },
  ])("is taken as said before $after: $isTaken", ({ after, isTaken }) => {
    expect(isSaid(TEXT + after, TEXT, "")).toBe(isTaken);
  });
});

describe("what may stand in front of a text", () => {
  const BEFORE = "The build has finished. Tests passed.";

  it.each([
    { said: "Don't. Allow: x", before: "" },
    { said: "Okay Allow: x", before: "" },
    { said: "Okay, allow: x", before: "" },
    { said: "Mm-hmm. Allow: x", before: "" },
    { said: "Okay. Don't allow: x", before: "" },
    { said: "has finished. Allow: x", before: BEFORE },
    { said: "sed. Allow: x", before: BEFORE },
  ])("is not $said", ({ said, before }) => {
    expect(isSaid(said, "Allow: x", before)).toBe(false);
  });

  it("is not the end of a number in the text before", () => {
    expect(isSaid("2.5 replicas", "5 replicas", "Replicas: 2.")).toBe(false);
  });

  it.each([
    { said: "Okay. Allow: x", before: "" },
    { said: "Okay. Got it. Allow: x", before: "" },
    { said: "Okay.Allow: x", before: "" },
    { said: "Tests passed. Allow: x", before: BEFORE },
    { said: "Tests passed. Okay. Allow: x", before: BEFORE },
  ])("may be $said", ({ said, before }) => {
    expect(isSaid(said, "Allow: x", before)).toBe(true);
  });
});
