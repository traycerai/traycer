import {
  canBeInNumber,
  spokenDigits,
  spokenNumber,
  type SaidNumber,
} from "@/lib/voice/spoken-number";

/** What the voice may say for a sign. */
const SIGN_NAMES: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["&", ["ampersand", "and"]],
  ["*", ["asterisk", "star"]],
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
  ["/", ["slash"]],
  ["~", ["tilde"]],
  ["_", ["underscore"]],
]);

/** One letter, one whole run of digits, or one sign of a text. Spaces are none. */
interface Atom {
  readonly kind: "letter" | "digits" | "sign";
  readonly value: string;
  /** Not in the middle of a word or a number. */
  readonly opens: boolean;
  /** Nothing stands right before it but a space. */
  readonly isApart: boolean;
  /**
   * For a sign that makes the number beside it another one: "-5", "3.5", "40%".
   * It is never left out.
   */
  readonly inNumber: boolean;
  /** For a sign that only marks how words belong together, and says nothing. */
  readonly isMark: boolean;
  /** For digits after the point of a number, which can be said one by one. */
  readonly isFraction: boolean;
  /** For a sign, how it can be said; never for a mark that only ends a phrase. */
  readonly names: ReadonlyArray<string>;
}

const ATOM_RE =
  /(?<inNumber>(?<=^|[\s("'“‘[])-(?=\d)|(?<=\d)[.,](?=\d)|(?<=\d\s?)%)|(?<digits>\d+)|(?<letter>[\p{L}\p{M}\p{N}])|(?<sign>\S)/gu;
/** A mark with nothing right after it: it ends a phrase and has no sound. */
const PHRASE_END_RE = /^[.,:;](?:\s|$)/u;
const IN_WORD_RE = /[\p{L}\p{M}\p{N}]$/u;
/** Signs that carry no meaning by themselves. The voice says none of the others unasked. */
const PUNCTUATION_RE = /^(?![#%&*/@\\_])\p{P}/u;
/** A dash that ends a word, as in "B-": that is a minus. */
const MINUS_RE = /[\p{L}\p{M}\p{N}]-(?![\p{L}\p{M}\p{N}])/u;

function atomsOf(text: string): ReadonlyArray<Atom> {
  const plain = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\u200d|\ufe0f/gu, "")
    .replace(/[\u2010-\u2015\u2212]/gu, "-")
    .replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?!\d)/gu, (grouped) =>
      grouped.replaceAll(",", ""),
    );
  let before: string | undefined;
  return Array.from(plain.matchAll(ATOM_RE), ({ index, groups, 0: value }) => {
    const isDigits = groups?.digits !== undefined;
    const isSign = !isDigits && groups?.letter === undefined;
    const signOrLetter = isSign ? "sign" : "letter";
    const ahead = plain.slice(Math.max(0, index - 2), index);
    const around = plain.slice(Math.max(0, index - 1), index + 2);
    const atom: Atom = {
      kind: isDigits ? "digits" : signOrLetter,
      value,
      opens: isSign || !IN_WORD_RE.test(ahead),
      isApart: /^$|\s$/.test(ahead),
      inNumber: groups?.inNumber !== undefined,
      isMark:
        groups?.inNumber === undefined &&
        PUNCTUATION_RE.test(value) &&
        !MINUS_RE.test(around),
      isFraction: isDigits && before === ".",
      names: PHRASE_END_RE.test(plain.slice(index, index + 2))
        ? []
        : (SIGN_NAMES.get(value) ?? []),
    };
    before = groups?.inNumber;
    return atom;
  });
}

/** Signs that make one word of what stands on both sides of them. */
const JOINER_RE = /^[-/'’_&@\\+]$/u;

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
    next.inNumber === due.inNumber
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

/** Whether a text can begin there: at a word, and not in the middle of a number. */
function canBegin(atoms: ReadonlyArray<Atom>, at: number): boolean {
  const { kind, opens, isApart } = atoms[at];
  if (at === 0) return true;
  const before = atoms[at - 1];
  if (!opens || before.inNumber) return false;
  if (!isApart && (kind === "sign" || JOINER_RE.test(before.value))) {
    return false;
  }
  return !beginsNumber(atoms, at) || !endsInNumber(atoms.slice(0, at));
}

function beginsNumber(atoms: ReadonlyArray<Atom>, at: number): boolean {
  return atoms[at].kind === "digits" || numberWords(atoms, at).length > 0;
}

/** Whether what was said before a number can be the start of it: "twenty", "minus". */
function endsInNumber(atoms: ReadonlyArray<Atom>): boolean {
  const last = atoms.findLastIndex(({ value }) => !/^[-,]$/.test(value));
  const start = atoms.findLastIndex(
    ({ kind, opens }, at) => at <= last && (kind !== "letter" || opens),
  );
  const word = atoms
    .slice(start, last + 1)
    .map(({ value }) => value)
    .join("");
  return (
    atoms.at(start)?.kind === "digits" ||
    canBeInNumber(word) ||
    ["minus", "negative", "point"].includes(word)
  );
}

function isSaidFrom(
  text: ReadonlyArray<Atom>,
  said: ReadonlyArray<Atom>,
  start: number,
): boolean {
  const seen = new Set<number>();
  const open: Place[] = [[0, start]];
  for (let place = open.pop(); place !== undefined; place = open.pop()) {
    const [textAt, saidAt] = place;
    const key = textAt * (said.length + 1) + saidAt;
    if (seen.has(key)) continue;
    seen.add(key);
    if (textAt < text.length) open.push(...placesAfter(text, said, place));
    else if (said.at(saidAt)?.opens !== false) return true;
  }
  return false;
}

export function isSaidWhole(transcript: string, text: string): boolean {
  const due = atomsOf(text);
  const said = atomsOf(transcript);
  return said.some((_, at) => canBegin(said, at) && isSaidFrom(due, said, at));
}
