import { diffArrays } from "diff";

/**
 * One character of the joined text, in order: kept from the saved text (with
 * its places in the text both started from and in the writer's, where they
 * have it), removed from the saved text, or added from the writer's.
 */
export type JoinStep =
  | {
      readonly kind: "keep";
      readonly saved: number;
      readonly base: number | null;
      readonly local: number | null;
    }
  | { readonly kind: "remove"; readonly saved: number }
  | { readonly kind: "add"; readonly local: number }
  | { readonly kind: "space" };

/** `side` holds `[from, to)` where the start held `[baseFrom, baseTo)`. */
interface Hunk {
  readonly baseFrom: number;
  readonly baseTo: number;
  readonly from: number;
  readonly to: number;
}

/** The changes of `side`. What both begin and end with is matched first: of
 * several equal alignments that is the one a person's edit left. */
export function textChanges(
  base: readonly string[],
  side: readonly string[],
): Hunk[] {
  const limit = Math.min(base.length, side.length);
  let lead = 0;
  while (lead < limit && base[lead] === side[lead]) lead++;
  let tail = 0;
  while (tail < limit - lead && base.at(-1 - tail) === side.at(-1 - tail))
    tail++;
  return changedMiddle(base, side, lead, tail);
}

// Budget comparisons rather than document length or the number of edits.
// Allow a linear pass through matching runs even on a very long line.
function boundedDiff(before: string[], after: string[]) {
  let work = before.length + after.length + 8192;
  const exhausted = new Error("Draft alignment budget exhausted");
  try {
    return diffArrays(before, after, {
      comparator: (a, b) => {
        if (--work < 0) throw exhausted;
        return a === b;
      },
    });
  } catch (error) {
    if (error !== exhausted) throw error;
    return null;
  }
}

function occurrences(tokens: string[]) {
  const positions = new Map<string, number>();
  for (const [index, token] of tokens.entries())
    positions.set(token, positions.has(token) ? -1 : index);
  return positions;
}

function alignedSeparator(
  before: string[],
  after: string[],
  i: number,
  j: number,
) {
  if (before[i] !== after[j] || !isSpace(before[i])) return false;
  const related = (left: string | undefined, right: string | undefined) =>
    left !== undefined &&
    right !== undefined &&
    (left.includes(right) || right.includes(left));
  return (
    related(before[i - 1], after[j - 1]) || related(before[i + 1], after[j + 1])
  );
}

// Unique unchanged words give the two documents unambiguous points of
// agreement. Keep separators between corresponding edits too, even if
// every word changed. Only an unmatched gap is a whole replacement.
function anchoredChanges(
  before: string[],
  after: string[],
  offset: number,
): Hunk[] {
  const left = occurrences(before);
  const right = occurrences(after);
  const changes: Hunk[] = [];
  let base = 0;
  let side = 0;
  function gap(baseTo: number, to: number) {
    while (base < baseTo && side < to && before[base] === after[side]) {
      base++;
      side++;
    }
    while (base < baseTo && side < to && before[baseTo - 1] === after[to - 1]) {
      baseTo--;
      to--;
    }
    if (baseTo - base === to - side && baseTo - base > 1) {
      for (let i = base; i < baseTo; i++) {
        const j = side + i - base;
        if (!alignedSeparator(before, after, i, j)) continue;
        if (base < i)
          changes.push({
            baseFrom: base + offset,
            baseTo: i + offset,
            from: side + offset,
            to: j + offset,
          });
        base = i + 1;
        side = j + 1;
      }
    }
    if (base < baseTo || side < to)
      changes.push({
        baseFrom: base + offset,
        baseTo: baseTo + offset,
        from: side + offset,
        to: to + offset,
      });
  }
  for (const [token, i] of left) {
    const j = right.get(token);
    if (i < base || j === undefined || j < side) continue;
    gap(i, j);
    base = i + 1;
    side = j + 1;
  }
  gap(before.length, after.length);
  return changes;
}

function changedMiddle(
  base: readonly string[],
  side: readonly string[],
  lead: number,
  tail: number,
): Hunk[] {
  const hunks: Hunk[] = [];
  let baseAt = lead;
  let at = lead;
  let open: Hunk | null = null;
  const baseTo = base.length - tail;
  const to = side.length - tail;
  if (lead === baseTo && lead === to) return [];
  if (lead === baseTo || lead === to)
    return [{ baseFrom: lead, baseTo, from: lead, to }];
  const left = base.slice(lead, baseTo);
  const right = side.slice(lead, to);
  const parts = boundedDiff(left, right);
  if (!parts) return anchoredChanges(left, right, lead);
  for (const part of parts) {
    const before: Hunk = open ?? {
      baseFrom: baseAt,
      baseTo: baseAt,
      from: at,
      to: at,
    };
    const count = part.value.length;
    if (!part.added) baseAt += count;
    if (!part.removed) at += count;
    if (part.added || part.removed) {
      open = { ...before, baseTo: baseAt, to: at };
    } else if (open !== null) {
      hunks.push(open);
      open = null;
    }
  }
  if (open !== null) hunks.push(open);
  return hunks;
}

/** The text's words, each with the space before it. */
function wordsOf(text: string): string[] {
  return text.match(/\s*\S+|\s+$/gu) ?? [];
}

/** Each character of `[0, length)` the side left, or a change of it, in order. */
function* walk(
  length: number,
  hunks: readonly Hunk[],
): Generator<{ readonly base: number; readonly side: number } | Hunk> {
  let base = 0;
  let side = 0;
  for (const hunk of [...hunks, null]) {
    const until = hunk === null ? length : hunk.baseFrom;
    while (base < until) yield { base: base++, side: side++ };
    if (hunk === null) return;
    yield hunk;
    base = hunk.baseTo;
    side = hunk.to;
  }
}

const wordCharacter = (character: string | undefined) =>
  character !== undefined && /[\p{L}\p{M}\p{N}\p{Pc}]/u.test(character);
const isSpace = (character: string | undefined): boolean =>
  character === undefined || /\s/u.test(character);

interface Range {
  readonly from: number;
  readonly to: number;
}

const lengthOf = (hunk: Hunk | undefined): number =>
  hunk === undefined ? 0 : hunk.to - hunk.from;

const adds = ({ from, to }: Hunk): boolean => from < to;

const removes = ({ baseFrom, baseTo }: Hunk): boolean => baseFrom < baseTo;

/**
 * What a side typed and deleted. One that did both made a single replacement
 * from its first to its last change: the letters a new word happens to share
 * with the old one are no place for the other's.
 */
function letterChanges(
  base: readonly string[],
  side: readonly string[],
): Hunk[] {
  const hunks = textChanges(base, side);
  if (!hunks.some(adds) || !hunks.some(removes)) return hunks;
  const last = hunks[hunks.length - 1];
  return [{ ...hunks[0], baseTo: last.baseTo, to: last.to }];
}

/**
 * Whether letters cannot settle what both changed: both typed and one also
 * deleted, so it replaced text the other typed into, or one deleted all the
 * words the other typed in.
 */
const replacedUnderTyping = (
  replacing: readonly Hunk[],
  left: readonly string[],
  typing: readonly Hunk[],
): boolean =>
  typing.some(adds) &&
  replacing.some(removes) &&
  (replacing.some(adds) || left.every(isSpace));

/**
 * Whether one deleted letters next to those the other replaced. A new word can
 * begin or end with a letter of the old one, so the deleted letter may be one
 * the other typed.
 */
const deletedBesideReplacement = (
  deleting: readonly Hunk[],
  replacing: readonly Hunk[],
): boolean =>
  replacing.some(
    (replaced) =>
      adds(replaced) &&
      removes(replaced) &&
      deleting.some(
        (hunk) =>
          removes(hunk) &&
          (hunk.baseFrom < replaced.baseFrom || hunk.baseTo > replaced.baseTo),
      ),
  );

/** Whether both versions of the words must stay, whoever saved first. */
const keepsBothVersions = (
  mine: readonly Hunk[],
  ours: readonly string[],
  theirs: readonly Hunk[],
  published: readonly string[],
): boolean =>
  replacedUnderTyping(mine, ours, theirs) ||
  replacedUnderTyping(theirs, published, mine) ||
  deletedBesideReplacement(mine, theirs) ||
  deletedBesideReplacement(theirs, mine);

/** The three texts as characters, and the steps written so far. */
class Join {
  readonly steps: JoinStep[] = [];

  constructor(
    private readonly base: readonly string[],
    private readonly local: readonly string[],
    private readonly saved: readonly string[],
  ) {}

  /**
   * What either deleted is gone and what either typed stays. False where one
   * replaced or removed the words the other typed in, or deleted next to what
   * the other replaced.
   */
  letters(base: Range, local: Range, saved: Range): boolean {
    const before = this.base.slice(base.from, base.to);
    const ours = this.local.slice(local.from, local.to);
    const mine = letterChanges(before, ours);
    const published = this.saved.slice(saved.from, saved.to);
    const theirs = letterChanges(before, published);
    if (keepsBothVersions(mine, ours, theirs, published)) return false;
    const theirsAt = new Map(theirs.map((hunk) => [hunk.baseFrom, hunk]));
    const mineAt = new Map(mine.map((hunk) => [hunk.baseFrom, hunk]));
    let localAt = local.from;
    let savedAt = saved.from;
    // Up to where in `before` each side's last change removed the letters.
    let localRemoved = 0;
    let savedRemoved = 0;
    for (let at = 0; at <= before.length; at++) {
      const peer = lengthOf(theirsAt.get(at));
      const own = lengthOf(mineAt.get(at));
      this.additions(
        { from: savedAt, to: savedAt + peer },
        { from: localAt, to: localAt + own },
        {
          previous:
            at === 0 ? (this.base[base.from - 1] ?? null) : before[at - 1],
          next: this.base[base.from + at],
        },
      );
      savedAt += peer;
      localAt += own;
      localRemoved = mineAt.get(at)?.baseTo ?? localRemoved;
      savedRemoved = theirsAt.get(at)?.baseTo ?? savedRemoved;
      if (at === before.length) break;
      const inLocal = at >= localRemoved;
      const inSaved = at >= savedRemoved;
      if (inLocal && inSaved)
        this.steps.push({
          kind: "keep",
          saved: savedAt,
          base: base.from + at,
          local: localAt,
        });
      else if (inSaved) this.steps.push({ kind: "remove", saved: savedAt });
      if (inLocal) localAt++;
      if (inSaved) savedAt++;
    }
    return true;
  }

  /**
   * What both added at one place, the saved text first. At the end of a word,
   * the letters both typed on in it come before the further words of either.
   * After a space both began new words, and a space between them lets the
   * writer's next character find its word.
   */
  private additions(
    saved: Range,
    local: Range,
    place: {
      readonly previous: string | null;
      readonly next: string | undefined;
    },
  ): void {
    const theirs = this.saved.slice(saved.from, saved.to);
    const ours = this.local.slice(local.from, local.to);
    if (theirs.length === 0) {
      this.add(local.from, local.to);
      return;
    }
    const newWords = place.previous === null || isSpace(place.previous);
    const lettersOf = (run: readonly string[]): number => {
      const end = run.findIndex(isSpace);
      return isSpace(place.next) && !newWords && end !== -1 ? end : run.length;
    };
    const theirLetters = lettersOf(theirs);
    const ourLetters = lettersOf(ours);
    this.keep(saved.from, theirLetters);
    if (
      newWords &&
      isSpace(place.next) &&
      (this.base.length === 0
        ? wordCharacter(theirs.at(-1)) && wordCharacter(ours[0])
        : !isSpace(theirs.at(-1)) && !isSpace(ours[0]))
    )
      this.steps.push({ kind: "space" });
    this.add(local.from, local.from + ourLetters);
    this.keep(saved.from + theirLetters, theirs.length - theirLetters);
    this.add(local.from + ourLetters, local.to);
  }

  /** Saved characters the writer does not have. */
  private keep(from: number, count: number): void {
    for (let index = 0; index < count; index++)
      this.steps.push({
        kind: "keep",
        saved: from + index,
        base: null,
        local: null,
      });
  }

  add(from: number, to: number): void {
    for (let local = from; local < to; local++)
      this.steps.push({ kind: "add", local });
  }

  /** The saved words stay as they are; a mark change of the writer's follows. */
  peer(base: Range, local: Range, saved: Range): void {
    const before = this.base.slice(base.from, base.to);
    const theirs = this.saved.slice(saved.from, saved.to);
    for (const part of walk(before.length, textChanges(before, theirs))) {
      if ("side" in part)
        this.steps.push({
          kind: "keep",
          saved: saved.from + part.side,
          base: base.from + part.base,
          local: local.from + part.base,
        });
      else this.keep(saved.from + part.from, part.to - part.from);
    }
  }

  /** The writer's change of words the saved text still has. */
  own(base: Range, local: Range, saved: Range): void {
    const before = this.base.slice(base.from, base.to);
    const ours = this.local.slice(local.from, local.to);
    for (const part of walk(before.length, textChanges(before, ours))) {
      if ("side" in part) {
        this.steps.push({
          kind: "keep",
          saved: saved.from + part.base,
          base: base.from + part.base,
          local: local.from + part.side,
        });
        continue;
      }
      for (let index = part.baseFrom; index < part.baseTo; index++)
        this.steps.push({ kind: "remove", saved: saved.from + index });
      this.add(local.from + part.from, local.from + part.to);
    }
  }

  /** Both versions of words letters cannot settle: as saved, then ours. */
  bothVersions(saved: Range, ours: readonly Range[]): void {
    this.keep(saved.from, saved.to - saved.from);
    let last = this.saved[saved.to - 1];
    for (const { from, to } of ours) {
      if (from === to) continue;
      if (!isSpace(last) && !isSpace(this.local[from]))
        this.steps.push({ kind: "space" });
      this.add(from, to);
      last = this.local[to - 1];
    }
  }
}

/** Whether both changed the same words, or both added words at one place. */
const overlap = (a: Hunk, b: Hunk): boolean =>
  (a.baseFrom < b.baseTo && b.baseFrom < a.baseTo) ||
  (a.baseFrom === b.baseFrom &&
    a.baseTo === b.baseTo &&
    a.baseFrom === a.baseTo);

/**
 * Where the overlap of `ours[i]` and `theirs[j]` ends, which can span several
 * changes on either side: the next change of each, and the base after it.
 */
function pastOverlap(
  ours: readonly Hunk[],
  theirs: readonly Hunk[],
  i: number,
  j: number,
): { readonly ours: number; readonly theirs: number; readonly base: number } {
  let base = Math.max(ours[i++].baseTo, theirs[j++].baseTo);
  for (;;) {
    if (i < ours.length && ours[i].baseFrom < base)
      base = Math.max(base, ours[i++].baseTo);
    else if (j < theirs.length && theirs[j].baseFrom < base)
      base = Math.max(base, theirs[j++].baseTo);
    else return { ours: i, theirs: j, base };
  }
}

/**
 * The whole text by its letters where both only added some. `null` where one
 * deleted any, or where one that either typed would not be in the text.
 */
function joinAddedLetters(
  base: readonly string[],
  local: readonly string[],
  saved: readonly string[],
): JoinStep[] | null {
  if (
    textChanges(base, local).some(removes) ||
    textChanges(base, saved).some(removes)
  )
    return null;
  const join = new Join(base, local, saved);
  const whole = (text: readonly string[]): Range => ({
    from: 0,
    to: text.length,
  });
  if (!join.letters(whole(base), whole(local), whole(saved))) return null;
  const letters = join.steps.filter(({ kind }) => kind !== "space").length;
  return letters === local.length + saved.length - base.length
    ? join.steps
    : null;
}

/** Whether the saved text's change comes before the writer's. */
const comesFirst = (peer: Hunk, mine: Hunk): boolean =>
  peer.baseFrom < mine.baseFrom ||
  (peer.baseFrom === mine.baseFrom && peer.baseTo <= mine.baseTo);

/** A text's words, and the characters a run of them takes up. */
const segments = new Intl.Segmenter("und", { granularity: "word" });

export function composerWords(text: string): string[] {
  if (!/\P{ASCII}/u.test(text))
    return text.match(/[a-zA-Z0-9_]+|[^\S\n]+|[\s\S]/gu) ?? [];
  const words: string[] = [];
  for (const { segment } of segments.segment(text)) {
    // A segment can contain apostrophes, number separators, or a chip.
    words.push(
      ...(segment.match(/[\p{L}\p{M}\p{N}\p{Pc}]+|[^\S\n]+|[\s\S]/gu) ?? []),
    );
  }
  return words;
}

function readWords(
  text: readonly string[],
  tokenize: (text: string) => string[],
) {
  const words = tokenize(text.join(""));
  const starts = [0];
  for (const word of words)
    starts.push(starts[starts.length - 1] + Array.from(word).length);
  const range = (from: number, to: number): Range => ({
    from: starts[from],
    to: starts[to],
  });
  return { words, range };
}

/**
 * Joins what the writer changed with what the saved text changed since `base`,
 * word by word, by the host's rules (`mergeEditorBodies`): different words
 * both apply, a word both typed or deleted in stays once with both changes,
 * saved letters first, and where one replaced text the other typed in, it
 * stays as saved with the writer's after it. Each text is given as its
 * characters.
 */
export function joinTypedText(
  base: readonly string[],
  local: readonly string[],
  saved: readonly string[],
): JoinStep[] {
  return joinWords(base, local, saved, wordsOf);
}

// Spaces between unrelated replacements are not evidence of shared
// wording. Keep each replacement intact instead of alternating its words.
function wordEdits(
  before: string[],
  after: string[],
  composer: boolean,
): Hunk[] {
  const changes = textChanges(before, after);
  if (!composer) return changes;
  const result: Hunk[] = [];
  for (const change of changes) {
    const previous = result.at(-1);
    if (
      previous &&
      (removes(previous) || removes(change)) &&
      before.slice(previous.baseTo, change.baseFrom).every(isSpace)
    ) {
      result[result.length - 1] = {
        ...previous,
        baseTo: change.baseTo,
        to: change.to,
      };
    } else result.push(change);
  }
  return result;
}

function canJoinLetters(
  tokenize: (text: string) => string[],
  base: number,
  ours: number,
  theirs: number,
) {
  return (
    tokenize === wordsOf ||
    base === 0 ||
    (base === 1 && ours <= 1 && theirs <= 1)
  );
}

export function joinWords(
  base: readonly string[],
  local: readonly string[],
  saved: readonly string[],
  tokenize: (text: string) => string[],
): JoinStep[] {
  const join = new Join(base, local, saved);
  const before = readWords(base, tokenize);
  const current = readWords(local, tokenize);
  const published = readWords(saved, tokenize);
  const ours = wordEdits(
    before.words,
    current.words,
    tokenize === composerWords,
  );
  const theirs = wordEdits(
    before.words,
    published.words,
    tokenize === composerWords,
  );
  let i = 0;
  let j = 0;
  let at = 0;
  let localAt = 0;
  let savedAt = 0;
  const unchanged = (until: number): void => {
    const count = until - at;
    join.peer(
      before.range(at, until),
      current.range(localAt, localAt + count),
      published.range(savedAt, savedAt + count),
    );
    at += count;
    localAt += count;
    savedAt += count;
  };
  while (i < ours.length || j < theirs.length) {
    const mine = ours.at(i);
    const peer = theirs.at(j);
    if (mine !== undefined && peer !== undefined && overlap(mine, peer)) {
      const from = Math.min(mine.baseFrom, peer.baseFrom);
      const first = i;
      const past = pastOverlap(ours, theirs, i, j);
      i = past.ours;
      j = past.theirs;
      const to = past.base;
      unchanged(from);
      const start = { local: localAt, saved: savedAt };
      const lastOurs = ours[i - 1];
      const lastTheirs = theirs[j - 1];
      localAt = lastOurs.to + to - lastOurs.baseTo;
      savedAt = lastTheirs.to + to - lastTheirs.baseTo;
      at = to;
      const localRange = current.range(start.local, localAt);
      const savedRange = published.range(start.saved, savedAt);
      if (
        canJoinLetters(
          tokenize,
          to - from,
          localAt - start.local,
          savedAt - start.saved,
        ) &&
        join.letters(before.range(from, to), localRange, savedRange)
      )
        continue;
      // A word alone can align with a later copy of itself, which reads as a
      // deletion nobody made. The whole text settles it, unless both changed
      // another place too, where one change can be in both.
      const changedElsewhere = ours.some(
        (hunk, index) =>
          (index < first || index >= i) &&
          theirs.some(
            (other) => hunk.baseFrom === other.baseFrom || overlap(hunk, other),
          ),
      );
      const whole =
        changedElsewhere || tokenize !== wordsOf
          ? null
          : joinAddedLetters(base, local, saved);
      if (whole !== null) return whole;
      join.bothVersions(
        savedRange,
        ours.slice(first, i).map((hunk) => current.range(hunk.from, hunk.to)),
      );
    } else if (
      peer !== undefined &&
      (mine === undefined || comesFirst(peer, mine))
    ) {
      unchanged(peer.baseFrom);
      const count = peer.baseTo - peer.baseFrom;
      join.peer(
        before.range(peer.baseFrom, peer.baseTo),
        current.range(localAt, localAt + count),
        published.range(peer.from, peer.to),
      );
      at = peer.baseTo;
      localAt += count;
      savedAt = peer.to;
      j++;
    } else if (mine !== undefined) {
      unchanged(mine.baseFrom);
      const count = mine.baseTo - mine.baseFrom;
      join.own(
        before.range(mine.baseFrom, mine.baseTo),
        current.range(mine.from, mine.to),
        published.range(savedAt, savedAt + count),
      );
      at = mine.baseTo;
      localAt = mine.to;
      savedAt += count;
      i++;
    }
  }
  unchanged(before.words.length);
  return join.steps;
}

/**
 * Whether `text` still reads as an edit of `base`: words with at least half of
 * the letters of `base` are in it, in order, as they were or typed on.
 */
export function keepsWordsOf(text: string, base: string): boolean {
  const words = base.match(/\S+/gu) ?? [];
  const others = text.match(/\S+/gu) ?? [];
  let kept = 0;
  let at = 0;
  let otherAt = 0;
  for (const { added, removed, value } of diffArrays(words, others, {
    comparator: (word, other) => typedOn(word, other) || typedOn(other, word),
  })) {
    // Of a word typed on, or partly removed, only what both have counts.
    if (!added && !removed)
      for (let index = 0; index < value.length; index++)
        kept += Math.min(
          words[at + index].length,
          others[otherAt + index].length,
        );
    if (!added) at += value.length;
    if (!removed) otherAt += value.length;
  }
  return words.length > 0 && kept * 2 >= words.join("").length;
}

/** Whether `longer` is `word`, or `word` with letters added in one place. */
function typedOn(word: string, longer: string): boolean {
  let lead = 0;
  while (lead < word.length && word[lead] === longer[lead]) lead++;
  return longer.length >= word.length && longer.endsWith(word.slice(lead));
}
