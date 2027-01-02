import {
  canBeInNumber,
  spokenDigits,
  spokenNumber,
  type SaidNumber,
} from "@/lib/voice/said-number";

/** What the voice may say for a sign, the usual name first. */
const SIGN_NAMES: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["&", ["and", "ampersand"]],
  ["*", ["star", "asterisk", "times"]],
  ["×", ["times", "by"]],
  ["÷", ["dividedby"]],
  ["^", ["caret", "tothepowerof"]],
  ["@", ["at"]],
  ["\\", ["backslash"]],
  [":", ["colon"]],
  [",", ["comma"]],
  ["-", ["dash", "hyphen", "minus", "negative"]],
  [".", ["dot", "period", "point"]],
  ["=", ["equals"]],
  ["#", ["hash"]],
  ["%", ["percent"]],
  ["|", ["pipe"]],
  ["+", ["plus"]],
  [";", ["semicolon"]],
  ["/", ["slash", "over", "outof"]],
  ["~", ["tilde", "about", "approximately", "around", "roughly"]],
  ["≈", ["about", "approximately", "around", "roughly"]],
  ["±", ["plusorminus", "plusminus"]],
  ["<", ["lessthan", "fewerthan", "under", "below"]],
  [">", ["greaterthan", "morethan", "over", "above"]],
  ["≤", ["lessthanorequalto", "atmost", "upto"]],
  ["≥", ["greaterthanorequalto", "atleast"]],
  ["≠", ["notequalto", "doesnotequal", "isnot"]],
  ["_", ["underscore"]],
  ["\u2013", ["dash"]],
  ["\u00b0", ["degrees", "degree"]],
  ["$", ["dollars"]],
  ["\u20ac", ["euros"]],
  ["\u00a3", ["pounds"]],
]);
const NAMES_AFTER_ONE: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["$", ["dollar"]],
  ["\u20ac", ["euro"]],
  ["\u00a3", ["pound"]],
]);

const NAMES_OF_MINUS = ["minus", "negative"];
/** Of a "-" right between two digits, which is that of a range more often. */
const NAMES_IN_RANGE = ["to", "through", ...NAMES_OF_MINUS];
const RANGE_RE = /^\d-\d$/u;

/** The minus of a number is never called a dash. */
function namesOf(
  sign: string,
  isOfNumber: boolean,
  digitsBefore: string,
  around: string,
): ReadonlyArray<string> {
  if (sign === "-" && isOfNumber) {
    return RANGE_RE.test(around) ? NAMES_IN_RANGE : NAMES_OF_MINUS;
  }
  const ofOne = digitsBefore === "1" ? NAMES_AFTER_ONE.get(sign) : undefined;
  return ofOne ?? SIGN_NAMES.get(sign) ?? [];
}

/** One letter, one whole run of digits, or one sign of a text. Spaces are none. */
export interface Atom {
  readonly kind: "letter" | "digits" | "sign";
  readonly value: string;
  /** Where it stands in the text, as {@link plainOf} has it. */
  readonly index: number;
  /** Not in the middle of a word or a number. */
  readonly opens: boolean;
  /**
   * For a sign without which the number beside it is another one, or no bound:
   * "-5", "1e-5", "3.5", ".5", "1/2", "40%", "<5". It is never left out.
   */
  readonly inNumber: boolean;
  /** For a sign that only marks how words belong together, and says nothing. */
  readonly isMark: boolean;
  /** For digits after the point of a number, which can be said one by one. */
  readonly isFraction: boolean;
  /** For a sign, how it can be said; never for a mark that only ends a phrase. */
  readonly names: ReadonlyArray<string>;
}

const ZONE =
  "utc|gmt|est|edt|cst|cdt|mst|mdt|pst|pdt|akst|hst|cet|cest|eet|eest|wet|bst|ist|jst|kst|aest|aedt|nzst";
const BEFORE_AMOUNT =
  "by|to|of|at|is|was|as|from|than|equals|and|or|between|below|above|under|over";
const oneOf = (words: string, gap: string): string =>
  String.raw`(?<![\p{L}\p{M}])(?:${words}|${words.toUpperCase()})${gap}`;
/** Behind it, a word that a number can hang on by a hyphen, and none of `not`. */
const afterWord = (gap: string, not: string): string =>
  String.raw`(?<=[\p{L}\p{M}]{2}${gap})(?<!${oneOf(not, gap)})`;
const MONTH = "(?:0[1-9]|1[0-2])";
const DAY = String.raw`(?:0[1-9]|[12]\d|3[01])(?!\d)`;
/**
 * A "-" before a number that is no minus: of "gpt-4" but not "UTC-5", with a
 * space on both sides as in "Small - 2 CPUs" but not "Adjust by - 5", and of a
 * full date.
 */
const HYPHEN = [
  String.raw`${afterWord("", ZONE)}-(?=\d)`,
  String.raw`${afterWord(String.raw`\s+`, `${ZONE}|${BEFORE_AMOUNT}`)}-(?=\s)`,
  String.raw`(?<=(?<![\d-])\d{4})-(?=${MONTH}-${DAY})`,
  String.raw`(?<=(?<![\d-])\d{4}-${MONTH})-(?=${DAY})`,
].join("|");
/** What can stand between a sign and the digits of its number. */
const TO_DIGITS = String.raw`\s*\p{Sc}?\s*\.?(?=\d)`;
const TO_SIGNED = String.raw`\s*[-\u2212]?${TO_DIGITS}`;
/** A currency in letters, as {@link casedOf} has "US$500", "USD 500", "R$ 20". */
const CODE = "[A-Z]{1,3}";
/** One after a minus. One letter needs its "$" there: "-A 3" and "-O2" are flags. */
const CODE_OF_MINUS = String.raw`(?:[A-Z]{2,3}|[A-Z](?=\s*[\d.]+ [$€£]))`;
const BOUND = "[<>≤≥≠≈±~^]";
const OF_NUMBER = [
  String.raw`\u2212|-(?=${TO_DIGITS})`,
  String.raw`(?<![\p{L}\p{M}\p{N}-])-(?=\s*${CODE_OF_MINUS}${TO_DIGITS})`,
  String.raw`(?<![\p{L}\p{M}\p{N}.])\.(?=\d)`,
  `${BOUND}(?=${TO_SIGNED})`,
  // Not the ">" of "RC1 -> RC2", nor the "<" of "<H1>".
  String.raw`(?<![-=])${BOUND}(?!${CODE}\d+>)(?=\s*[-\u2212]?\s*${CODE}${TO_SIGNED})`,
  String.raw`(?<=\d\s*[%$€£]?\s*)[/*×÷+](?=${TO_SIGNED})`,
  String.raw`(?<=\d)[.,](?=\d)`,
  String.raw`(?<=\d\s*)[%$€£]`,
].join("|");
/** An en dash before a number, which can be a minus or not, as "-" can. */
const DASH_OF_NUMBER_RE = new RegExp(
  String.raw`[\u2012\u2013](?=\s*(?:${CODE})?${TO_DIGITS})`,
  "gu",
);
/** Capitals that can be a currency, which only their case tells from a word. */
const CASE_RE = new RegExp(
  String.raw`(${CODE}(?=[\s\p{Sc}\p{Pd}\u2212.]*\d))|[A-Z]+|[^A-Z]+`,
  "gu",
);
const ATOM_RE = new RegExp(
  String.raw`(?<hyphen>${HYPHEN})|(?<inNumber>${OF_NUMBER})|(?<digits>\d+)|(?<letter>[\p{L}\p{M}\p{N}])|(?<sign>\S)`,
  "gu",
);
/** A mark with nothing right after it: it ends a phrase and has no sound. */
const PHRASE_END_RE = /^[.,:;](?:\s|$)/u;
const IN_WORD_RE = /[\p{L}\p{M}\p{N}]$/u;
/** Signs that carry no meaning by themselves. The voice says none of the others unasked. */
const PUNCTUATION_RE = /^(?![#%&*/@\\_])\p{P}/u;
/** A dash that ends a word, as in "B-": that is a minus. */
const MINUS_RE = /[\p{L}\p{M}\p{N}]-(?![\p{L}\p{M}\p{N}])/u;

/** {@link plainOf} a text, but for the case of what can be a currency. */
function casedOf(text: string): string {
  return text
    .normalize("NFKC")
    .replace(
      CASE_RE,
      (part: string, code: string | undefined) => code ?? part.toLowerCase(),
    )
    .replace(/\u200d|\ufe0f|\u20e3/gu, "")
    .replace(/(?<=\d)[\u2012\u2013](?=\d)/gu, "-")
    .replace(/[\u2012\u2013](?=(?:\p{Sc}\s?)?\.?\d)/gu, "\u2212")
    .replace(/[\u2010\u2011]/gu, "-")
    .replaceAll("<=", "≤")
    .replaceAll(">=", "≥")
    .replaceAll("!=", "≠")
    .replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?!\d)/gu, (grouped) =>
      grouped.replaceAll(",", ""),
    )
    .replace(/([-\u2212]?)([$€£])\s?([-\u2212]?\d*\.?\d+)/gu, " $1$3 $2")
    .replace(DASH_OF_NUMBER_RE, "-")
    .replace(/[\u2012-\u2015]/gu, "\u2013");
}

/**
 * A text in one spelling of what can be written in several. A minus sign stays
 * one, where "-" can be a hyphen, and so is an en dash right before a number.
 * Any other en dash before a number is a "-". An amount goes before its
 * currency, as it is said.
 */
export function plainOf(text: string): string {
  return casedOf(text).toLowerCase();
}

export function atomsOf(text: string): ReadonlyArray<Atom> {
  const plain = casedOf(text);
  let before: string | undefined;
  let digitsBefore = "";
  return Array.from(plain.matchAll(ATOM_RE), ({ index, groups, 0: raw }) => {
    const value = raw === "\u2212" ? "-" : raw.toLowerCase();
    const isDigits = groups?.digits !== undefined;
    const isSign = !isDigits && groups?.letter === undefined;
    const inNumber = groups?.inNumber !== undefined;
    const signOrLetter = isSign ? "sign" : "letter";
    const isJoined = IN_WORD_RE.test(
      plain.slice(Math.max(0, index - 2), index),
    );
    const around = plain.slice(Math.max(0, index - 1), index + 2);
    const atom: Atom = {
      kind: isDigits ? "digits" : signOrLetter,
      value,
      index,
      opens: isSign || !isJoined,
      inNumber,
      isMark: !inNumber && PUNCTUATION_RE.test(value) && !MINUS_RE.test(around),
      isFraction: isDigits && before === ".",
      names: PHRASE_END_RE.test(plain.slice(index, index + 2))
        ? []
        : namesOf(value, inNumber, digitsBefore, around),
    };
    before = groups?.inNumber;
    digitsBefore = isDigits && !atom.isFraction ? value : "";
    return atom;
  });
}

interface Word {
  readonly text: string;
  readonly end: number;
}

/** The words of a number from `start` on, over a hyphen or a comma between them. */
function numberWords(
  atoms: ReadonlyArray<Atom>,
  start: number,
): ReadonlyArray<Word> {
  const words: Word[] = [];
  let at = start;
  while (at < atoms.length && atoms[at].kind === "letter") {
    let end = at + 1;
    while (atoms.at(end)?.kind === "letter" && !atoms[end].opens) end += 1;
    const text = atoms
      .slice(at, end)
      .map(({ value }) => value)
      .join("");
    if (!canBeInNumber(text)) break;
    words.push({ text, end });
    at = end;
    while (atoms.at(at)?.kind === "sign" && /[-,]/.test(atoms[at].value))
      at += 1;
  }
  return words;
}

/** Where a number in digits has been said in words from `start` on; `null` for not. */
function endOfNumber(
  { value, isFraction }: Atom,
  atoms: ReadonlyArray<Atom>,
  start: number,
): number | null {
  if (!atoms[start].opens) return null;
  const words = numberWords(atoms, start);
  const texts = words.map(({ text }) => text);
  const isSpelled = isFraction || value.startsWith("0");
  const readings: ReadonlyArray<SaidNumber | null> = [
    spokenNumber(texts),
    isSpelled ? spokenDigits(texts) : null,
  ];
  for (const reading of readings) {
    if (reading?.digits === value) return words[reading.used - 1].end;
  }
  return null;
}

/** Where `name` has been said from `start` on; `null` for not. */
function endOfName(
  name: string,
  atoms: ReadonlyArray<Atom>,
  start: number,
): number | null {
  const isNamed = Array.from(name).every((letter, offset) => {
    const atom = atoms.at(start + offset);
    return atom?.kind === "letter" && atom.value === letter;
  });
  return isNamed ? start + name.length : null;
}

/** How far a text and what was said have been compared. */
type Place = readonly [text: number, said: number];

function isSame(due: Atom, next: Atom): boolean {
  return (
    next.kind === due.kind &&
    next.value === due.value &&
    next.isMark === due.isMark
  );
}

/** Whether a dash stands where another sign was due: a minus, not that sign left out. */
function saysMinusFor(due: Atom, next: Atom | undefined): boolean {
  return due.kind === "sign" && !due.isMark && next?.value === "-";
}

/** Every way to go on from a place. */
function placesAfter(
  text: ReadonlyArray<Atom>,
  said: ReadonlyArray<Atom>,
  [textAt, saidAt]: Place,
): ReadonlyArray<Place> {
  const due = text[textAt];
  const places: Place[] = [];
  const next = said.at(saidAt);
  const isMinus = saysMinusFor(due, next);
  if (due.kind === "sign" && !due.inNumber && !isMinus) {
    places.push([textAt + 1, saidAt]);
  }
  if (next === undefined) return places;
  if (isSame(due, next)) places.push([textAt + 1, saidAt + 1]);
  if (next.kind === "sign") {
    if (next.isMark && !isMinus) places.push([textAt, saidAt + 1]);
    return places;
  }
  if (due.kind === "letter" && next.kind === "digits") {
    const end = endOfNumber(next, text, textAt);
    if (end !== null) places.push([end, saidAt + 1]);
  }
  const ends = [
    ...due.names.map((name) => endOfName(name, said, saidAt)),
    due.kind === "digits" && next.kind === "letter"
      ? endOfNumber(due, said, saidAt)
      : null,
  ];
  for (const end of ends) {
    if (end !== null) places.push([textAt + 1, end]);
  }
  return places;
}

/**
 * Where what was said from `from` on has gone through the rest of the text, at
 * a place that `canEnd`; `null` for nowhere.
 */
function endOfSaid(
  text: ReadonlyArray<Atom>,
  said: ReadonlyArray<Atom>,
  from: Place,
  canEnd: (saidAt: number) => boolean,
): number | null {
  const seen = new Set<number>();
  const open: Place[] = [from];
  for (let place = open.pop(); place !== undefined; place = open.pop()) {
    const [textAt, saidAt] = place;
    const key = textAt * (said.length + 1) + saidAt;
    if (seen.has(key)) continue;
    seen.add(key);
    if (textAt < text.length) open.push(...placesAfter(text, said, place));
    else if (canEnd(saidAt)) return saidAt;
  }
  return null;
}

/** Whether `said` is the text from `textAt` on, and nothing else. */
function isAllOf(
  text: ReadonlyArray<Atom>,
  textAt: number,
  said: ReadonlyArray<Atom>,
): boolean {
  const end = endOfSaid(text, said, [textAt, 0], (saidAt) =>
    said.slice(saidAt).every(({ isMark }) => isMark),
  );
  return end !== null;
}

/** What the voice may say before a text it was handed, and still have said that. */
export interface MayPrecede {
  /** The lines it acknowledges with. */
  readonly lines: ReadonlyArray<string>;
  /** The text it was handed before: it may still be saying the end of it. */
  readonly text: string;
}

const SENTENCE_END_RE = /(?<=[.!?。])/u;

/** What was said without the whole sentences of it that are one of the lines. */
function withoutLines(
  said: string,
  lines: ReadonlyArray<string>,
): ReadonlyArray<Atom> {
  const ofLines = lines.map(atomsOf);
  const rest = said.split(SENTENCE_END_RE).filter((sentence) => {
    const atoms = atomsOf(sentence);
    return !ofLines.some((line) => isAllOf(line, 0, atoms));
  });
  return atomsOf(rest.join(""));
}

/** Whether `front` is whole sentences, all of them what may precede a text. */
function canPrecede(front: string, { lines, text }: MayPrecede): boolean {
  if (!/[.!?。]\s*$/u.test(front)) return false;
  const said = withoutLines(front, lines);
  if (said.every(({ isMark }) => isMark)) return true;
  const before = atomsOf(text);
  return before.some(({ opens }, at) => opens && isAllOf(before, at, said));
}

/** A text the voice has said whole, and what else it had said by then. */
export interface SaidWhole {
  readonly front: string;
  /** The text as the voice said it. */
  readonly own: string;
  readonly after: string;
}

/**
 * Where the voice has said `text` whole; `null` where it has not, where anything
 * stands in front that may not precede it, or anything but its acknowledgements
 * after it: that may take the text back.
 */
export function aroundWhole(
  transcript: string,
  text: string,
  mayPrecede: MayPrecede,
): SaidWhole | null {
  const due = atomsOf(text);
  const said = atomsOf(transcript);
  const plain = casedOf(transcript);
  for (const [at, { index }] of said.entries()) {
    const end = endOfSaid(
      due,
      said,
      [0, at],
      (saidAt) => said.at(saidAt)?.opens !== false,
    );
    if (end === null) continue;
    const front = plain.slice(0, index);
    const isPartOfOne = at > 0 && said[at - 1].inNumber;
    if (isPartOfOne || (at > 0 && !canPrecede(front, mayPrecede))) continue;
    const endsAt = end < said.length ? said[end].index : plain.length;
    const after = plain.slice(endsAt);
    const rest = withoutLines(after, mayPrecede.lines);
    if (rest.every(({ isMark }) => isMark)) {
      return { front, own: plain.slice(index, endsAt), after };
    }
  }
  return null;
}
