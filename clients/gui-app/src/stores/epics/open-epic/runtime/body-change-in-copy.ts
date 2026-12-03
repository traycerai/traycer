import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { diffArrays } from "diff";
import * as Y from "yjs";
import { artifactProofSchema } from "./worker/artifact-replay-schema";
import { readArtifactBodyReplayProof } from "./worker/stage-artifact-body-replay";

/**
 * A stretch of a body's paragraphs, in document order. `own` is set where this
 * window wrote or deleted.
 */
interface Stretch {
  /** How it read without this window's changes. */
  readonly was: readonly string[];
  /** Every paragraph that stood here before one of them, `was` included. */
  readonly past: readonly string[];
  /** How it reads now. */
  readonly is: readonly string[];
  readonly own: boolean;
}

/** The changes one window made to a body. */
export interface BodyChanges {
  /** The whole body, cut where this window changed it. */
  readonly stretches: readonly Stretch[];
  /** {@link Outline.shared} of the whole body. */
  readonly shared: readonly number[];
}

/** A body before and after an edit of this window. */
export interface BodyEdit {
  readonly before: ProseMirrorNode;
  readonly after: ProseMirrorNode;
}

const DOCUMENT_START = "start";
const DOCUMENT_END = "end";

/**
 * A body as the list of its paragraphs. Each is written with the containers it
 * stands in and whether it starts the innermost one, so a list item, a table
 * cell and a plain paragraph are each one, and a change to one of them is told
 * apart from a change to the next.
 */
interface Outline {
  readonly paragraphs: readonly string[];
  /**
   * How many containers each paragraph has in common with the one before it.
   * Two items of one list and one item in each of two lists differ only here.
   */
  readonly shared: readonly number[];
}

function outlineOf(body: ProseMirrorNode): Outline {
  const paragraphs: string[] = [];
  const shared: number[] = [];
  let previous: readonly object[] = [];
  const visit = (
    node: ProseMirrorNode,
    containers: readonly unknown[],
    path: readonly object[],
  ) => {
    if (node.isTextblock || node.isAtom || node.childCount === 0) {
      const apart = path.findIndex((step, depth) => previous[depth] !== step);
      const common = apart === -1 ? path.length : apart;
      const startsContainer = common < path.length;
      paragraphs.push(
        JSON.stringify([[...containers, startsContainer], node.toJSON()]),
      );
      shared.push(common);
      previous = path;
      return;
    }
    const within = [...containers, node.type.name, node.attrs];
    const inside = [...path, {}];
    node.forEach((child) => {
      visit(child, within, inside);
    });
  };
  body.forEach((child) => {
    visit(child, [], []);
  });
  return { paragraphs, shared };
}

/** `from` to `to` before an edit became `start` to `end` after it. */
interface Replacement {
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly end: number;
}

/** What turns `before` into `after`, in order, with no two replacements touching. */
function replacementsOf(
  before: readonly string[],
  after: readonly string[],
): readonly Replacement[] {
  const limit = Math.min(before.length, after.length);
  let head = 0;
  while (head < limit && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < limit - head && before.at(-1 - tail) === after.at(-1 - tail))
    tail += 1;
  const replacements: Replacement[] = [];
  let from = head;
  let start = head;
  let open: Replacement | null = null;
  for (const { value, added, removed } of diffArrays(
    before.slice(head, before.length - tail),
    after.slice(head, after.length - tail),
  )) {
    if (!added && !removed) {
      if (open !== null) replacements.push(open);
      open = null;
      from += value.length;
      start += value.length;
      continue;
    }
    open ??= { from, to: from, start, end: start };
    if (added) start += value.length;
    if (removed) from += value.length;
    open = { ...open, to: from, end: start };
  }
  return open === null ? replacements : [...replacements, open];
}

/**
 * `replacement` with the paragraph next to it wherever the edit also changed
 * which containers the two stand in together.
 */
function withRegroupedNeighbours(
  { from, to, start, end }: Replacement,
  before: Outline,
  after: Outline,
): Replacement {
  const was = before.shared.slice(from, to + 1);
  const is = after.shared.slice(start, end + 1);
  if (to === before.paragraphs.length) was.push(0);
  if (end === after.paragraphs.length) is.push(0);
  const replacesAny = from < to && start < end;
  const acrossChanged = Math.min(...was) !== Math.min(...is);
  const left = replacesAny ? was[0] !== is[0] : acrossChanged;
  const right = replacesAny ? was.at(-1) !== is.at(-1) : acrossChanged;
  const back = left && from > 0 ? 1 : 0;
  const on = right && to < before.paragraphs.length ? 1 : 0;
  return {
    from: from - back,
    to: to + on,
    start: start - back,
    end: end + on,
  };
}

/**
 * What this window's edit replaced. A list or a list item that it split or
 * joined reads the same paragraph by paragraph, so the two paragraphs at that
 * place count as replaced.
 */
function ownReplacementsOf(
  before: Outline,
  after: Outline,
): readonly Replacement[] {
  const found: Replacement[] = [];
  let from = 0;
  let start = 0;
  const addRegroupedUpTo = (to: number) => {
    for (let kept = 1; from + kept < to; kept += 1)
      if (before.shared[from + kept] !== after.shared[start + kept])
        found.push({
          from: from + kept - 1,
          to: from + kept + 1,
          start: start + kept - 1,
          end: start + kept + 1,
        });
  };
  for (const replacement of replacementsOf(
    before.paragraphs,
    after.paragraphs,
  )) {
    addRegroupedUpTo(replacement.from);
    found.push(withRegroupedNeighbours(replacement, before, after));
    from = replacement.to;
    start = replacement.end;
  }
  addRegroupedUpTo(before.paragraphs.length);
  const joined: Replacement[] = [];
  for (const next of found) {
    const last = joined.at(-1);
    if (last === undefined || last.to < next.from) joined.push(next);
    else
      joined.splice(-1, 1, {
        from: Math.min(last.from, next.from),
        to: Math.max(last.to, next.to),
        start: Math.min(last.start, next.start),
        end: Math.max(last.end, next.end),
      });
  }
  return joined;
}

/**
 * `stretches` after one replacement. Where somebody else wrote in a stretch of
 * this window, the stretch stays this window's and reads as both of them left
 * it.
 */
function afterReplacement(
  stretches: readonly Stretch[],
  { from, to }: Replacement,
  added: readonly string[],
  own: boolean,
): readonly Stretch[] {
  let index = 0;
  let start = 0;
  while (
    index < stretches.length &&
    start + stretches[index].is.length <= from
  ) {
    start += stretches[index].is.length;
    index += 1;
  }
  let next = index;
  let end = start;
  // What is written where this window deleted belongs to that deletion: on
  // which side of it the new paragraph stands is not sure.
  if (from === to && start === from)
    while (index > 0 && stretches[index - 1].is.length === 0) index -= 1;
  while (next < stretches.length && end < to) {
    end += stretches[next].is.length;
    next += 1;
  }
  // Inside a stretch, even where nothing of it is replaced.
  if (next === index && start < from) {
    end += stretches[next].is.length;
    next += 1;
  }
  const touched = stretches.slice(index, next);
  const read = touched.flatMap(({ is }) => is);
  const is = [
    ...read.slice(0, from - start),
    ...added,
    ...read.slice(to - start),
  ];
  const replaced: readonly Stretch[] =
    own || touched.some((stretch) => stretch.own)
      ? [
          {
            was: touched.flatMap(({ was }) => was),
            past: touched.flatMap(({ past, is: until }) => [...past, ...until]),
            is,
            own: true,
          },
        ]
      : is.map((paragraph) => ({
          was: [paragraph],
          past: [],
          is: [paragraph],
          own: false,
        }));
  return [...stretches.slice(0, index), ...replaced, ...stretches.slice(next)];
}

/** `stretches` after the body came to read as `next`. */
function afterEdit(
  stretches: readonly Stretch[],
  replacements: readonly Replacement[],
  next: Outline,
  own: boolean,
): readonly Stretch[] {
  // From the last one, so that the places of the others stay as they are.
  return replacements.reduceRight<readonly Stretch[]>(
    (result, replacement) =>
      afterReplacement(
        result,
        replacement,
        next.paragraphs.slice(replacement.start, replacement.end),
        own,
      ),
    stretches,
  );
}

/**
 * What this window changed in a body, from its edits in order and the whole
 * body as it reads in the end. What differs between one edit and the next, and
 * after the last one, somebody else wrote.
 */
export function changesOfEdits(
  edits: readonly BodyEdit[],
  whole: ProseMirrorNode,
): BodyChanges {
  let stretches: readonly Stretch[] = [];
  let current: Outline = { paragraphs: [], shared: [] };
  const takeFromOthers = (next: Outline) => {
    stretches = afterEdit(
      stretches,
      replacementsOf(current.paragraphs, next.paragraphs),
      next,
      false,
    );
    current = next;
  };
  for (const edit of edits) {
    const before = outlineOf(edit.before);
    const after = outlineOf(edit.after);
    takeFromOthers(before);
    stretches = afterEdit(
      stretches,
      ownReplacementsOf(before, after),
      after,
      true,
    );
    current = after;
  }
  takeFromOthers(outlineOf(whole));
  return { stretches: joinDeletions(stretches), shared: current.shared };
}

function countOf(paragraphs: readonly string[]): (paragraph: string) => number {
  const counts = new Map<string, number>();
  for (const paragraph of paragraphs)
    counts.set(paragraph, (counts.get(paragraph) ?? 0) + 1);
  return (paragraph) => counts.get(paragraph) ?? 0;
}

/**
 * Where `run` starts in `outline`, each place it does: the same paragraphs, each
 * with as many containers in common with the one before it.
 */
function placesOf(run: Outline, outline: Outline): readonly number[] {
  return outline.paragraphs.flatMap((_, at) =>
    run.paragraphs.every(
      (paragraph, offset) =>
        outline.paragraphs[at + offset] === paragraph &&
        (offset === 0 || outline.shared[at + offset] === run.shared[offset]),
    )
      ? [at]
      : [],
  );
}

function sliceOutline(
  { paragraphs, shared }: Outline,
  from: number,
  to: number,
): Outline {
  return {
    paragraphs: paragraphs.slice(from, to),
    shared: shared.slice(from, to),
  };
}

interface ParagraphJson {
  readonly type: string;
  readonly text?: string;
  readonly content?: readonly ParagraphJson[];
}

function readParagraph(paragraph: string): ParagraphJson {
  const [, node] = JSON.parse(paragraph) as readonly [unknown, ParagraphJson];
  return node;
}

function isEmptyParagraph(paragraph: string): boolean {
  const { type, content } = readParagraph(paragraph);
  return type === "paragraph" && content === undefined;
}

function wordsOf(paragraph: string): readonly string[] {
  const textOf = ({ text, content }: ParagraphJson): string =>
    text ?? (content ?? []).map(textOf).join("");
  return (
    textOf(readParagraph(paragraph))
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** A whole body, with its two ends as paragraphs to stand next to. */
interface BoundedBody extends Outline {
  readonly count: (paragraph: string) => number;
}

function bounded({ paragraphs, shared }: Outline): BoundedBody {
  const withEnds = [DOCUMENT_START, ...paragraphs, DOCUMENT_END];
  return {
    paragraphs: withEnds,
    shared: [0, ...shared, 0],
    count: countOf(withEnds),
  };
}

/** One stretch of this window, and where it stands in the body it belongs to. */
interface OwnStretch extends Omit<Stretch, "own"> {
  readonly from: number;
  readonly to: number;
}

/**
 * Every paragraph the window wrote is in the copy, and none it replaced or
 * deleted is left there. Empty paragraphs are not counted: others come and go.
 */
function holdsOutcome(
  { was, past, is }: OwnStretch,
  body: BoundedBody,
  copy: BoundedBody,
): boolean {
  const before = countOf(was);
  const after = countOf(is);
  return [...new Set([...past, ...is])].every((paragraph) => {
    if (isEmptyParagraph(paragraph)) return true;
    const found = copy.count(paragraph);
    const wanted = body.count(paragraph);
    if (after(paragraph) > before(paragraph)) return found >= wanted;
    return (
      (after(paragraph) > 0 && after(paragraph) === before(paragraph)) ||
      found <= wanted
    );
  });
}

/** `run` is in the copy at as many places as in the body, or more. */
function holdsRun(run: Outline, body: BoundedBody, copy: BoundedBody): boolean {
  return placesOf(run, copy).length >= placesOf(run, body).length;
}

interface Span {
  readonly from: number;
  readonly to: number;
}

interface Landmarks {
  /** In the body, and in the copy: the paragraphs strictly between the two. */
  readonly between: readonly [Span, Span];
  /** Whether at least one of the two is a paragraph, not an end of the body. */
  readonly hasParagraph: boolean;
}

/**
 * The nearest paragraph on each side of a stretch that the body and the copy
 * both have exactly once, or null when the copy has them in another order. One
 * that reads as a paragraph of the stretch once did is none: the other can have
 * been the one that changed.
 */
function landmarksAround(
  { past, from, to }: OwnStretch,
  body: BoundedBody,
  copy: BoundedBody,
): Landmarks | null {
  const isLandmark = (paragraph: string) =>
    body.count(paragraph) === 1 &&
    copy.count(paragraph) === 1 &&
    !past.includes(paragraph);
  let left = from - 1;
  let right = to;
  while (!isLandmark(body.paragraphs[left])) left -= 1;
  while (!isLandmark(body.paragraphs[right])) right += 1;
  const start = copy.paragraphs.indexOf(body.paragraphs[left]);
  const end = copy.paragraphs.indexOf(body.paragraphs[right]);
  return start > end
    ? null
    : {
        between: [
          { from: left + 1, to: right },
          { from: start + 1, to: end },
        ],
        hasParagraph: left > 0 || right < body.paragraphs.length - 1,
      };
}

/**
 * Whether the window deleted a paragraph here: fewer stand here than did, or
 * one of them has no word in a paragraph of its own that stands here now.
 */
function deletesParagraph({ was, is }: Pick<Stretch, "was" | "is">): boolean {
  if (is.length < Math.max(was.length, 1)) return true;
  const left = is.map(wordsOf);
  return was.some((paragraph) => {
    if (isEmptyParagraph(paragraph)) return false;
    const words = new Set(wordsOf(paragraph));
    const kept = left.findIndex((other) =>
      other.some((word) => words.has(word)),
    );
    if (kept === -1) return true;
    left.splice(kept, 1);
    return false;
  });
}

/**
 * Stretches of this window that stand next to each other are one where it
 * deleted in either: which of them the deleted paragraph stood in is not sure.
 */
function joinDeletions(stretches: readonly Stretch[]): readonly Stretch[] {
  const joined: Stretch[] = [];
  for (const stretch of stretches) {
    const last = joined.at(-1);
    if (
      last?.own === true &&
      stretch.own &&
      (deletesParagraph(last) || deletesParagraph(stretch))
    )
      joined.splice(-1, 1, {
        was: [...last.was, ...stretch.was],
        past: [...last.past, ...stretch.past],
        is: [...last.is, ...stretch.is],
        own: true,
      });
    else joined.push(stretch);
  }
  return joined;
}

/**
 * Whether `now` is `once` with words of somebody else in one place, and with
 * none of `gone` among them. All of `once` has to be in it: a paragraph that
 * was rewritten can be any of those that stood there.
 */
function reads(now: string, once: string, gone: ReadonlySet<string>): boolean {
  const words = wordsOf(now);
  const kept = wordsOf(once);
  const added = words.length - kept.length;
  if (kept.length === 0 || added < 0) return false;
  let head = 0;
  while (head < kept.length && words[head] === kept[head]) head += 1;
  return (
    kept.slice(head).every((word, at) => words[head + added + at] === word) &&
    !words.slice(head, head + added).some((word) => gone.has(word))
  );
}

/**
 * Every paragraph of `found` is one of `wanted`, in the same order, as it was or
 * with somebody else's words added.
 */
function hasNothingElse(
  found: readonly string[],
  wanted: readonly string[],
  gone: ReadonlySet<string>,
): boolean {
  let at = 0;
  return found.every((paragraph) => {
    while (
      at < wanted.length &&
      wanted[at] !== paragraph &&
      !reads(paragraph, wanted[at], gone)
    )
      at += 1;
    at += 1;
    return at <= wanted.length;
  });
}

/** Both share as many containers with what stands before and after them. */
function isGroupedAlike(
  { from, to }: OwnStretch,
  body: BoundedBody,
  at: number,
  copy: BoundedBody,
): boolean {
  return (
    copy.shared[at] === body.shared[from] &&
    copy.shared[at + to - from] === body.shared[to]
  );
}

/**
 * Nothing else stands where the window deleted: the paragraphs around it are
 * next to what it left there, or to each other. One that reads as the deleted
 * one did cannot tell which of them is gone, so the next one that reads
 * differently is taken.
 *
 * Where others changed those too, whatever is between the next paragraphs that
 * are still there must have stood there after the deletion. One that did not
 * can be the deleted paragraph as somebody else rewrote it, however little the
 * two have in common.
 */
function holdsDeletion(
  stretch: OwnStretch,
  body: BoundedBody,
  copy: BoundedBody,
): boolean {
  const { past, from, to } = stretch;
  let left = from - 1;
  let right = to;
  while (past.includes(body.paragraphs[left])) left -= 1;
  while (past.includes(body.paragraphs[right])) right += 1;
  if (holdsRun(sliceOutline(body, left, right + 1), body, copy)) return true;
  const around = landmarksAround(stretch, body, copy);
  if (around === null || !around.hasParagraph) return false;
  const [wanted, found] = around.between;
  return (
    hasNothingElse(
      copy.paragraphs.slice(found.from, found.to),
      body.paragraphs.slice(wanted.from, wanted.to),
      new Set(past.flatMap(wordsOf)),
    ) &&
    (from === to ||
      placesOf(sliceOutline(body, from, to), copy).some(
        (at) =>
          at >= found.from &&
          at + to - from <= found.to &&
          isGroupedAlike(stretch, body, at, copy),
      ))
  );
}

/**
 * What the window wrote stands between the same paragraphs, however many others
 * changed in between. Only where it cannot be mistaken: the text is there once,
 * and no paragraph that read as the replaced one did can have been changed in
 * its stead.
 */
function holdsBetweenSameParagraphs(
  stretch: OwnStretch,
  body: BoundedBody,
  copy: BoundedBody,
): boolean {
  const { was, is, from, to } = stretch;
  const run = sliceOutline(body, from, to);
  if (
    is.every(isEmptyParagraph) ||
    placesOf(run, body).length !== 1 ||
    placesOf(run, copy).length !== 1
  )
    return false;
  const replaced = was.filter((paragraph) => !isEmptyParagraph(paragraph));
  const before = countOf(was);
  const after = countOf(is);
  const stoodOnce = (paragraph: string) =>
    body.count(paragraph) - after(paragraph) + before(paragraph) === 1;
  if (!replaced.every(stoodOnce)) return false;
  const around = landmarksAround(stretch, body, copy);
  return (
    around !== null &&
    (replaced.length > 0 || around.hasParagraph) &&
    placesOf(run, copy).every(
      (at) =>
        at >= around.between[1].from && at + to - from <= around.between[1].to,
    )
  );
}

function holdsStretch(
  stretch: OwnStretch,
  body: BoundedBody,
  copy: BoundedBody,
): boolean {
  const { from, to } = stretch;
  if (!holdsOutcome(stretch, body, copy)) return false;
  if (deletesParagraph(stretch)) return holdsDeletion(stretch, body, copy);
  const standsAtSameIndex =
    copy.paragraphs.length === body.paragraphs.length &&
    placesOf(sliceOutline(body, from, to), copy).includes(from);
  return (
    standsAtSameIndex ||
    holdsRun(sliceOutline(body, from - 1, to), body, copy) ||
    holdsRun(sliceOutline(body, from, to + 1), body, copy) ||
    holdsBetweenSameParagraphs(stretch, body, copy)
  );
}

/**
 * Whether `copy` holds every change this window made, each at its own place:
 * the paragraphs it changed read there as they do in the body the changes were
 * read from, marks and containers included, and those it deleted are gone. What else differs
 * does not matter. Somebody else's change in one of its paragraphs makes the
 * answer false, and a word elsewhere in the copy is never taken for it.
 *
 * A wrong "false" waits, or writes the change again, which a person can see. A
 * wrong "true" drops it. So every doubt is answered with false.
 */
export function copyHoldsChanges(
  changes: BodyChanges,
  copy: ProseMirrorNode,
): boolean {
  const body = bounded({
    paragraphs: changes.stretches.flatMap(({ is }) => is),
    shared: changes.shared,
  });
  const held = bounded(outlineOf(copy));
  let from = 1;
  return changes.stretches.every(({ was, past, is, own }) => {
    const stretch = { was, past, is, from, to: from + is.length };
    from = stretch.to;
    return !own || holdsStretch(stretch, body, held);
  });
}

/** A markdown body, or null when it is incomplete or cannot be read whole. */
function readBody(
  artifactId: string,
  update: Uint8Array,
): ProseMirrorNode | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    const proof = readArtifactBodyReplayProof(doc, artifactId);
    if (proof === null || proof.canvas !== null) return null;
    return proof.body ?? artifactProofSchema.topNodeType.create();
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

/**
 * {@link changesOfEdits} for edits kept as whole Yjs histories. Null when there
 * is no edit, one of them cannot be read, or the document is a canvas.
 */
export function readBodyChanges({
  artifactId,
  edits,
  whole,
}: {
  readonly artifactId: string;
  readonly edits: readonly Pick<
    ArtifactBodyReplaySource,
    "baseUpdate" | "localUpdate"
  >[];
  readonly whole: Uint8Array;
}): BodyChanges | null {
  if (edits.length === 0) return null;
  const read: BodyEdit[] = [];
  for (const { baseUpdate, localUpdate } of edits) {
    const before = readBody(artifactId, baseUpdate);
    const after = readBody(artifactId, localUpdate);
    if (before === null || after === null) return null;
    read.push({ before, after });
  }
  const body = readBody(artifactId, whole);
  return body === null ? null : changesOfEdits(read, body);
}

/** {@link copyHoldsChanges} for a copy kept as a whole Yjs history. */
export function bodyHoldsChanges(
  artifactId: string,
  changes: BodyChanges,
  copy: Uint8Array,
): boolean {
  const body = readBody(artifactId, copy);
  return body !== null && copyHoldsChanges(changes, body);
}
