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

/** What asks for the last thing said again. */
const AGAIN_FORMS: ReadonlySet<string> = new Set([
  "say that again",
  "say it again",
  "repeat that",
  "can you repeat that",
]);
/** What asks for a card's choices again. */
const CHOICES_FORMS: ReadonlySet<string> = new Set(
  ["are", "were"].flatMap((verb) =>
    ["my", "the"].flatMap((whose) =>
      ["choices", "options"].map((what) => `what ${verb} ${whose} ${what}`),
    ),
  ),
);

const WAITING_FORMS: ReadonlySet<string> = new Set([
  "what's waiting",
  "whats waiting",
  "what is waiting",
  "what's waiting for me",
  "whats waiting for me",
  "what is waiting for me",
  "what's waiting on me",
  "what is waiting on me",
  "is anything waiting",
  "is anything waiting for me",
  "anything waiting",
  "anything waiting for me",
  "anything pending",
  "is anything pending",
  "what's pending",
  "what is pending",
  "what do you need",
  "what do you need from me",
  "do you need anything from me",
  "anything you need from me",
  "what needs me",
  "what needs my attention",
  "anything that needs my attention",
  "any questions for me",
  "are there any questions",
  "any open questions",
  "do you have any questions for me",
  "what questions do you have",
  "what are the open questions",
  "what are my open questions",
  ...["read my cards", "read the cards", "go through my cards"].flatMap(
    (request) => [
      request,
      `can you ${request}`,
      `could you ${request}`,
      `would you ${request}`,
    ],
  ),
]);
const WAITING_LEADS: ReadonlySet<string> = new Set([
  "hi",
  "hello",
  "hey",
  "tracy",
  "so",
  "ok",
  "okay",
]);

/** The words of a reply, without what it carries at either end. */
function coreWords(said: string): ReadonlyArray<string> {
  const words = said
    .toLowerCase()
    .replaceAll("’", "'")
    .replaceAll(/\bthank you\b/g, "thanks")
    .split(/[^\p{L}\p{N}']+/u)
    .filter((word) => word.length > 0);
  const isSaid = (word: string): boolean => !PADDING.has(word);
  return words.slice(words.findIndex(isSaid), words.findLastIndex(isSaid) + 1);
}

/**
 * A whole reply to "is that right?", by fixed forms: a yes or a no with
 * nothing else in it but padding. `null` for a question and for anything
 * that is neither.
 */
export function yesOrNo(said: string): "yes" | "no" | null {
  if (said.includes("?")) return null;
  const core = coreWords(said);
  if (
    core.some((word) => NO_WORDS.has(word)) &&
    core.every((word) => NO_WORDS.has(word) || NO_COMPANIONS.has(word))
  ) {
    return "no";
  }
  return YES_FORMS.has(core.join(" ")) ? "yes" : null;
}

/**
 * What a whole reply asks to hear once more, by fixed forms: the last thing
 * said, or the card with its choices. `null` for anything else.
 */
export function askedToHear(said: string): "last" | "choices" | null {
  const core = coreWords(said).join(" ");
  if (AGAIN_FORMS.has(core)) return "last";
  return CHOICES_FORMS.has(core) ? "choices" : null;
}

/** Whether a whole reply asks to hear the cards waiting for the person. */
export function askedForWaitingCards(said: string): boolean {
  const core = coreWords(said);
  const start = core.findIndex(
    (word) => !WAITING_LEADS.has(word) && !PADDING.has(word),
  );
  return start >= 0 && WAITING_FORMS.has(core.slice(start).join(" "));
}
