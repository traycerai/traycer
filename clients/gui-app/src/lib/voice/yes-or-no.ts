/** The words of a whole yes on their own. */
const YES_WORDS = [
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "correct",
  "right",
  "ok",
  "okay",
  "absolutely",
  "definitely",
  "affirmative",
];
/** What a yes may say it does. */
const YES_ACTIONS = ["go ahead", "do it", "send it"];
/**
 * Every whole reply that is a yes once its padding is off. Matched whole,
 * never as a part of a longer sentence ("do you send it" is none of them).
 */
const YES_FORMS: ReadonlySet<string> = new Set([
  ...YES_WORDS,
  ...YES_ACTIONS,
  ...YES_WORDS.flatMap((word) =>
    [...YES_ACTIONS, "it is", "that's right", "thats right"].map(
      (rest) => `${word} ${rest}`,
    ),
  ),
  "it is",
  "that's right",
  "thats right",
  "that's fine",
  "thats fine",
  "sounds good",
]);
const NO_WORDS: ReadonlySet<string> = new Set([
  "no",
  "nope",
  "nah",
  "don't",
  "dont",
  "not",
  "cancel",
  "stop",
  "never",
]);
/** Words a no may carry beside its negative ("no, don't send it"). */
const NO_COMPANIONS: ReadonlySet<string> = new Set([
  "do",
  "send",
  "it",
  "it's",
  "that",
  "that's",
  "right",
  "go",
  "ahead",
  "yet",
  "thanks",
]);
/** What a reply may carry at either end, taken off before matching. */
const PADDING: ReadonlySet<string> = new Set([
  "please",
  "oh",
  "um",
  "uh",
  "well",
  "thanks",
]);

/**
 * A whole reply to "is that right?", by fixed forms: a yes or a no with
 * nothing else in it but padding. `null` for a question and for anything
 * that is neither.
 */
export function yesOrNo(said: string): "yes" | "no" | null {
  if (said.includes("?")) return null;
  const words = said
    .toLowerCase()
    .replaceAll("’", "'")
    .replaceAll(/\bthank you\b/g, "thanks")
    .split(/[^\p{L}\p{N}']+/u)
    .filter((word) => word.length > 0);
  const isSaid = (word: string): boolean => !PADDING.has(word);
  const core = words.slice(
    words.findIndex(isSaid),
    words.findLastIndex(isSaid) + 1,
  );
  if (
    core.some((word) => NO_WORDS.has(word)) &&
    core.every((word) => NO_WORDS.has(word) || NO_COMPANIONS.has(word))
  ) {
    return "no";
  }
  return YES_FORMS.has(core.join(" ")) ? "yes" : null;
}
