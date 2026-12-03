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

/**
 * The changes one window made to a body: the whole body, cut where this window
 * changed it.
 */
export type BodyChanges = readonly Stretch[];

/** A body before and after an edit of this window. */
export interface BodyEdit {
  readonly before: ProseMirrorNode;
  readonly after: ProseMirrorNode;
}

const DOCUMENT_START = "start";
const DOCUMENT_END = "end";

/**
 * The paragraphs of a body in document order, each with the containers it
 * stands in. A list item, a table cell and a plain paragraph are each one, so
 * a change to one of them is told apart from a change to the next.
 */
function paragraphsOf(body: ProseMirrorNode): readonly string[] {
  const paragraphs: string[] = [];
  const visit = (node: ProseMirrorNode, containers: readonly unknown[]) => {
    if (node.isTextblock || node.isAtom || node.childCount === 0) {
      paragraphs.push(JSON.stringify([containers, node.toJSON()]));
      return;
    }
    const within = [...containers, node.type.name, node.attrs];
    node.forEach((child) => {
      visit(child, within);
    });
  };
  body.forEach((child) => {
    visit(child, []);
  });
  return paragraphs;
}

interface Replacement {
  readonly from: number;
  readonly to: number;
  readonly added: readonly string[];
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
  let at = head;
  let open: Replacement | null = null;
  for (const { value, added, removed } of diffArrays(
    before.slice(head, before.length - tail),
    after.slice(head, after.length - tail),
  )) {
    if (!added && !removed) {
      if (open !== null) replacements.push(open);
      open = null;
      at += value.length;
      continue;
    }
    open ??= { from: at, to: at, added: [] };
    if (added) open = { ...open, added: [...open.added, ...value] };
    if (removed) {
      at += value.length;
      open = { ...open, to: at };
    }
  }
  return open === null ? replacements : [...replacements, open];
}

/**
 * `changes` after the body came to read as `next`. Where somebody else wrote
 * in a stretch of this window, the stretch stays this window's and reads as
 * both of them left it.
 */
function afterEdit(
  changes: BodyChanges,
  next: readonly string[],
  own: boolean,
): BodyChanges {
  const result: Stretch[] = [];
  let index = 0;
  let position = 0;
  const current = changes.flatMap(({ is }) => is);
  for (const { from, to, added } of replacementsOf(current, next)) {
    while (
      index < changes.length &&
      position + changes[index].is.length <= from
    ) {
      result.push(changes[index]);
      position += changes[index].is.length;
      index += 1;
    }
    const start = position;
    const touched: Stretch[] = [];
    while (index < changes.length && position < to) {
      touched.push(changes[index]);
      position += changes[index].is.length;
      index += 1;
    }
    if (!own && !touched.some((stretch) => stretch.own)) {
      result.push(
        ...added.map((paragraph) => ({
          was: [paragraph],
          past: [],
          is: [paragraph],
          own: false,
        })),
      );
      continue;
    }
    result.push({
      was: touched.flatMap(({ was }) => was),
      past: touched.flatMap(({ past, is }) => [...past, ...is]),
      is: [
        ...current.slice(start, from),
        ...added,
        ...current.slice(to, position),
      ],
      own: true,
    });
  }
  return [...result, ...changes.slice(index)];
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
  let changes: BodyChanges = [];
  for (const { before, after } of edits) {
    changes = afterEdit(changes, paragraphsOf(before), false);
    changes = afterEdit(changes, paragraphsOf(after), true);
  }
  return joinDeletions(afterEdit(changes, paragraphsOf(whole), false));
}

function countOf(paragraphs: readonly string[]): (paragraph: string) => number {
  const counts = new Map<string, number>();
  for (const paragraph of paragraphs)
    counts.set(paragraph, (counts.get(paragraph) ?? 0) + 1);
  return (paragraph) => counts.get(paragraph) ?? 0;
}

/** Where `run` starts in `paragraphs`, each place it does. */
function placesOf(
  run: readonly string[],
  paragraphs: readonly string[],
): readonly number[] {
  return paragraphs.flatMap((_, at) =>
    run.every((paragraph, offset) => paragraphs[at + offset] === paragraph)
      ? [at]
      : [],
  );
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
interface BoundedBody {
  readonly paragraphs: readonly string[];
  readonly count: (paragraph: string) => number;
}

function bounded(paragraphs: readonly string[]): BoundedBody {
  const withEnds = [DOCUMENT_START, ...paragraphs, DOCUMENT_END];
  return { paragraphs: withEnds, count: countOf(withEnds) };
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
function holdsRun(
  run: readonly string[],
  body: BoundedBody,
  copy: BoundedBody,
): boolean {
  return (
    placesOf(run, copy.paragraphs).length >=
    placesOf(run, body.paragraphs).length
  );
}

interface Landmarks {
  /** In the body, and in the copy: the paragraphs strictly between the two. */
  readonly between: readonly [readonly string[], readonly string[]];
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
          body.paragraphs.slice(left + 1, right),
          copy.paragraphs.slice(start + 1, end),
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
function joinDeletions(changes: BodyChanges): BodyChanges {
  const joined: Stretch[] = [];
  for (const stretch of changes) {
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
 * Nothing else stands where the window deleted: the paragraphs around it are
 * next to what it left there, or to each other. One that reads as the deleted
 * one did cannot tell which of them is gone, so the next one that reads
 * differently is taken.
 *
 * Where others changed those, what stands there must be no more than there was,
 * and nothing new there may share a word with what was deleted: that could be
 * the deleted paragraph with somebody else's words in it.
 */
function holdsDeletion(
  stretch: OwnStretch,
  body: BoundedBody,
  copy: BoundedBody,
): boolean {
  const { past, is, from, to } = stretch;
  let left = from - 1;
  let right = to;
  while (past.includes(body.paragraphs[left])) left -= 1;
  while (past.includes(body.paragraphs[right])) right += 1;
  if (holdsRun(body.paragraphs.slice(left, right + 1), body, copy)) return true;
  const around = landmarksAround(stretch, body, copy);
  if (around === null || !around.hasParagraph) return false;
  const [wanted, found] = around.between;
  const wantedCount = countOf(wanted);
  const foundCount = countOf(found);
  const deleted = new Set(past.flatMap(wordsOf));
  return (
    found.length <= wanted.length &&
    (is.length === 0 || placesOf(is, found).length > 0) &&
    past.every((paragraph) => wordsOf(paragraph).length > 0) &&
    found.every(
      (paragraph) =>
        foundCount(paragraph) <= wantedCount(paragraph) ||
        !wordsOf(paragraph).some((word) => deleted.has(word)),
    )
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
  const { was, is } = stretch;
  if (
    is.every(isEmptyParagraph) ||
    placesOf(is, body.paragraphs).length !== 1 ||
    placesOf(is, copy.paragraphs).length !== 1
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
    placesOf(is, around.between[1]).length === 1
  );
}

function holdsStretch(
  stretch: OwnStretch,
  body: BoundedBody,
  copy: BoundedBody,
): boolean {
  const { is, from, to } = stretch;
  if (!holdsOutcome(stretch, body, copy)) return false;
  if (deletesParagraph(stretch)) return holdsDeletion(stretch, body, copy);
  const standsAtSameIndex =
    copy.paragraphs.length === body.paragraphs.length &&
    is.every(
      (paragraph, offset) => copy.paragraphs[from + offset] === paragraph,
    );
  return (
    standsAtSameIndex ||
    holdsRun(body.paragraphs.slice(from - 1, to), body, copy) ||
    holdsRun(body.paragraphs.slice(from, to + 1), body, copy) ||
    holdsBetweenSameParagraphs(stretch, body, copy)
  );
}

/**
 * Whether `copy` holds every change this window made, each at its own place:
 * the paragraphs it changed read there as they do in the body the changes were
 * read from, marks included, and those it deleted are gone. What else differs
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
  const body = bounded(changes.flatMap(({ is }) => is));
  const held = bounded(paragraphsOf(copy));
  let from = 1;
  return changes.every(({ was, past, is, own }) => {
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
