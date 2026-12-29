/**
 * A call's fixed facts: when the voice holds the floor, what it says when it
 * does, and what ends a call by voice. The lines are
 * app copy the voice says word for word; the persona says nothing else of
 * its own beyond its acknowledgement.
 */

/**
 * How long the person waits, for a reply from a turn that runs or for a chat
 * that is away to take their words, before the voice says one hold line. A
 * product choice, not a measurement: an appended line takes about a second to
 * start playing, which bounds it only below.
 */
export const CALL_HOLD_DELAY_MS = 4_000;

/** The usual line the voice says after the hold delay. */
export const CALL_HOLD_LINE = "Still working on it.";

/** Said once per call on a slow reply while cards from before the call are held. */
export const CALL_HELD_CARDS_LINE =
  "Something is waiting for your answer. Say what's waiting to hear it.";

/**
 * How long words wait for a chat that is reconnecting before the bot counts as
 * out of reach. A dropped connection is tried again after about 1, 3 and 7
 * seconds, so the wait outlasts a short drop.
 */
export const CALL_AWAY_LIMIT_MS = 15_000;

/** What the voice says when the bot's turn failed; the call stays open. */
export function callFailureLine(botTitle: string): string {
  return `${botTitle} couldn't finish that. The call is still open.`;
}

/** What the voice says for a reply it could not be brought to read. */
export const CALL_UNREAD_REPLY_LINE =
  "That reply couldn't be read aloud. It's on screen.";

/** What the voice says when the bot cannot be reached; the call then ends. */
export function callUnreachableLine(botTitle: string): string {
  return `${botTitle} can't be reached right now.`;
}

/**
 * What ends a call by voice: an utterance that is only one of these, whatever
 * its case and punctuation. It is never sent.
 */
const CALL_END_PHRASES: ReadonlyArray<string> = [
  "end call",
  "end the call",
  "hang up",
  "goodbye",
  "bye",
];

/** Whether an utterance is only an end phrase. */
export function isCallEndPhrase(said: string): boolean {
  return CALL_END_PHRASES.includes(spokenWords(said));
}

/** A line's words, lowercased and without punctuation, one space apart. */
function spokenWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .join(" ");
}

/**
 * The acknowledgement lines a sentence can be held to, from the lines a mint
 * named. A line counts when it has letters and is one sentence: a line with a
 * terminal mark inside it would be heard as two sentences, neither of them
 * the line. None usable means no utterance could ever close.
 */
export function usableAcknowledgements(
  lines: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return lines.filter(
    (line) =>
      sentencePieces(line).filter((piece) => spokenLetters(piece).length > 0)
        .length === 1,
  );
}

/** A moment of a call: how much the person had said (an input position), and when. */
export interface CallMoment {
  readonly position: number;
  readonly at: number;
}

/**
 * The sentence of the voice's output transcript being heard: its text so
 * far, and its letters as the deltas that brought them, each with the moment
 * it came and whether it began a word. The vendor marks no turn, so what the
 * voice says is told sentence by sentence, against the acknowledgement lines
 * the mint named.
 */
export interface OutputSentence {
  readonly text: string;
  readonly parts: ReadonlyArray<SentencePart>;
}

interface SentencePart {
  readonly letters: string;
  readonly began: CallMoment;
  /**
   * The text before its first letter or digit does not end in one, or that
   * first letter is a capital: a word, not the rest of one.
   */
  readonly opensWord: boolean;
}

export const NO_OUTPUT_SENTENCE: OutputSentence = { text: "", parts: [] };

/**
 * Hears one output transcript delta that came at `now`, against the
 * acknowledgement `lines` ({@link usableAcknowledgements}). Returns the
 * sentence after it, and, for each acknowledgement the delta ends, the moment
 * it began: the person's words before it are one utterance
 * (`createUtteranceBoundary`).
 *
 * A sentence ends at a terminal mark and may span deltas. It is an
 * acknowledgement when its letters and digits are one of the lines', from
 * its start or from the start of one of its deltas that begins a word: a
 * reading the person cut short, which ends without a mark, runs into the
 * acknowledgement that follows it, a separate output of the vendor's and so a
 * separate delta, which may come with no space before it but then opens with
 * a capital. Every other sentence (a reading of a reply, or noise) closes
 * nothing.
 */
export function hearOutput(
  sentence: OutputSentence,
  lines: ReadonlyArray<string>,
  delta: string,
  now: CallMoment,
): {
  readonly sentence: OutputSentence;
  readonly closes: ReadonlyArray<CallMoment>;
} {
  const closes: CallMoment[] = [];
  let { text, parts } = sentence;
  for (const piece of sentencePieces(delta)) {
    const first = piece.search(/[\p{L}\p{N}]/u);
    if (first !== -1) {
      const before = text + piece.slice(0, first);
      parts = [
        ...parts,
        {
          letters: spokenLetters(piece),
          began: now,
          opensWord:
            !/[\p{L}\p{N}]$/u.test(before) ||
            /\p{Lu}/u.test(piece.charAt(first)),
        },
      ];
    }
    text += piece;
    if (!/[.!?]$/.test(piece)) continue;
    const began = acknowledgementStart(parts, lines);
    if (began !== null) closes.push(began);
    text = "";
    parts = [];
  }
  return { sentence: { text, parts }, closes };
}

/** A text split after each run of terminal marks. */
function sentencePieces(text: string): ReadonlyArray<string> {
  return text.match(/[^.!?]*[.!?]+|[^.!?]+/g) ?? [];
}

/**
 * Where the acknowledgement that ends a sentence began: the earliest of its
 * parts that begins a word and from which the rest is one of the lines.
 * `null` for none.
 */
function acknowledgementStart(
  parts: ReadonlyArray<SentencePart>,
  lines: ReadonlyArray<string>,
): CallMoment | null {
  const forms = lines.map(spokenLetters);
  const start = parts.findIndex(
    (part, index) =>
      part.opensWord &&
      forms.includes(
        parts
          .slice(index)
          .map((rest) => rest.letters)
          .join(""),
      ),
  );
  return parts[start]?.began ?? null;
}

/** A text's letters and digits, lowercased: how what the voice says is held to a line. */
function spokenLetters(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * The re-mint threshold on the vendor's context usage ratio. The probe
 * (2026-10-30) measured the window filling at about 0.0094 a minute on
 * near-silence, reaching the vendor's own 0.9 engine replacement near
 * minute 95; re-minting at 0.8 (about minute 85) keeps the replacement the
 * app's.
 */
export const REMINT_CONTEXT_USAGE_RATIO = 0.8;

/**
 * How long before the session's expiry a re-mint is due, whatever the usage
 * says. It waits for the voice to be done with the text it is saying, and the
 * longest text the voice is handed fits in the wait.
 */
export const REMINT_BEFORE_EXPIRY_MS = 150_000;
/** The latest a re-mint that is due happens, even during a reading. */
export const REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS = 15_000;

/**
 * A started session that ends within this is short-lived: it did not outlive
 * the ceiling the engine gives its own handshake (10 s), so nobody got a word
 * in or out of it.
 */
export const SHORT_SESSION_MS = 10_000;

/**
 * Consecutive short-lived sessions before the re-mint stops and the call
 * ends with "connection": the scheduler's own retry budget. Each re-mint is
 * a billed server row and a vendor connect.
 */
export const MAX_SHORT_SESSIONS = 3;

/** Who said a caption line: the person, or the bot the call is with. */
export function captionSpeaker(
  direction: "input" | "output",
  botTitle: string,
): string {
  return direction === "input" ? "You:" : `${botTitle}:`;
}
