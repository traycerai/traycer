import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { diffArrays } from "diff";
import * as Y from "yjs";
import { hash53 } from "@/lib/text-hash";
import { artifactProofSchema } from "./worker/artifact-replay-schema";
import { readArtifactBodyReplayProof } from "./worker/stage-artifact-body-replay";

type Counts = Map<string, number>;

/** A run of blocks of a body. `own` is set where this window wrote or deleted. */
interface Stretch {
  readonly blocks: readonly string[];
  readonly own: boolean;
  /** The hash of every block that stood here earlier and was replaced. */
  readonly past: Set<number>;
  /** How many more of a {@link piecesOf piece} stood here once than do now. */
  readonly gone: Counts;
  /** The same, without pieces that only got letters added, as a half word. */
  readonly taken: Counts;
  /** Whether this window's last change here wrote a block that is new here. */
  readonly endsNew: boolean;
}

/** The changes one window made to a body. */
export interface BodyChanges {
  /** The whole body, cut where this window changed it. */
  readonly stretches: readonly Stretch[];
  /** Every block that stood more than once in the body at one time. */
  readonly repeated: ReadonlySet<string>;
}

/** What the rest of a body reads as where `removed` stood from `from` on. */
interface Replacement {
  readonly from: number;
  readonly removed: readonly string[];
  readonly added: readonly string[];
}

/** One top-level block. A whole list, table or quote is one. */
export function blockOf(node: ProseMirrorNode): string {
  return JSON.stringify(node.toJSON());
}

export function blocksOf(body: ProseMirrorNode): readonly string[] {
  return body.children.map(blockOf);
}

function add(counts: Counts, value: string, count: number): void {
  const sum = (counts.get(value) ?? 0) + count;
  if (sum > 0) counts.set(value, sum);
  else counts.delete(value);
}

/** How often each value is in `values`. */
function countOf(values: readonly string[]): Counts {
  const counts: Counts = new Map();
  for (const value of values) add(counts, value, 1);
  return counts;
}

interface BlockJson {
  readonly type: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly content?: readonly BlockJson[];
}

function readBlock(block: string): BlockJson {
  return JSON.parse(block) as BlockJson;
}

function isBlank(block: string): boolean {
  const { type, content } = readBlock(block);
  return type === "paragraph" && content === undefined;
}

/**
 * The words of some blocks, every other character that is no white space, and
 * the type of each node without content. What such a node says is in its
 * attributes, such as the label of a reference. One word can be spelled in
 * several Unicode forms, so all text is read in one.
 */
function piecesOf(blocks: readonly string[]): readonly string[] {
  const pieces: string[] = [];
  const addText = (text: string) => {
    const read = text.normalize("NFKC").toLowerCase();
    for (const [piece] of read.matchAll(
      /[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu,
    ))
      pieces.push(piece);
  };
  const visit = ({ type, attrs, content }: BlockJson) => {
    if (content === undefined) {
      pieces.push(`<${type}>`);
      for (const value of Object.values(attrs ?? {}))
        if (typeof value === "string") addText(value);
      return;
    }
    addText(content.map((child) => child.text ?? " ").join(""));
    for (const child of content) if (child.text === undefined) visit(child);
  };
  for (const block of blocks) visit(readBlock(block));
  return pieces;
}

/** How many values `left` and `right` share at their start, up to `limit`. */
function sharedStart<T>(
  left: ArrayLike<T>,
  right: ArrayLike<T>,
  limit: number,
): number {
  let shared = 0;
  while (shared < limit && left[shared] === right[shared]) shared += 1;
  return shared;
}

function sharedEnd<T>(
  left: ArrayLike<T>,
  right: ArrayLike<T>,
  limit: number,
): number {
  let shared = 0;
  while (
    shared < limit &&
    left[left.length - 1 - shared] === right[right.length - 1 - shared]
  )
    shared += 1;
  return shared;
}

/** Whether `added` is `removed` with something written into it in one place. */
function onlyAdds({ removed, added }: Replacement): boolean {
  const was = removed.join("");
  const is = added.join("");
  if (is.length < was.length) return false;
  const start = sharedStart(was, is, was.length);
  return start + sharedEnd(was, is, was.length - start) === was.length;
}

/** What to replace in `was`, from its start to its end, to read as `next`. */
function replacementsOf(
  was: readonly string[],
  next: readonly string[],
): readonly Replacement[] {
  const shorter = Math.min(was.length, next.length);
  const start = sharedStart(was, next, shorter);
  const end = sharedEnd(was, next, shorter - start);
  const replacements: Replacement[] = [];
  let from = start;
  let removed: readonly string[] = [];
  let added: readonly string[] = [];
  const close = () => {
    if (removed.length + added.length > 0)
      replacements.push({ from, removed, added });
    from += added.length;
    removed = [];
    added = [];
  };
  for (const part of diffArrays(
    was.slice(start, was.length - end),
    next.slice(start, next.length - end),
  )) {
    if (part.removed) removed = part.value;
    else if (part.added) added = part.value;
    else {
      close();
      from += part.value.length;
    }
  }
  close();
  return replacements;
}

function newStretch(block: string): Stretch {
  return {
    blocks: [block],
    own: false,
    past: new Set(),
    gone: new Map(),
    taken: new Map(),
    endsNew: false,
  };
}

/** The stretches that a replacement touches, as one that this window changed. */
function joinStretches(touched: readonly Stretch[]): Stretch {
  if (touched.length === 1) return touched[0];
  const joined = { past: new Set<number>(), gone: new Map(), taken: new Map() };
  for (const { past, gone, taken } of touched) {
    for (const block of past) joined.past.add(block);
    for (const [piece, count] of gone) add(joined.gone, piece, count);
    for (const [piece, count] of taken) add(joined.taken, piece, count);
  }
  return {
    ...joined,
    blocks: touched.flatMap(({ blocks }) => blocks),
    own: true,
    endsNew: false,
  };
}

/** `stretch` after a replacement in it. Its sets and counts go on in the result. */
function changeStretch(
  stretch: Stretch,
  at: number,
  replacement: Replacement,
  own: boolean,
): Stretch {
  const { removed, added } = replacement;
  const { blocks, past, gone, taken } = stretch;
  for (const block of removed) past.add(hash53(block, 0));
  const change = countOf(piecesOf(added));
  for (const piece of piecesOf(removed))
    change.set(piece, (change.get(piece) ?? 0) - 1);
  const addsOnly = onlyAdds(replacement);
  for (const [piece, count] of change) {
    add(gone, piece, -count);
    if (count > 0 || !addsOnly) add(taken, piece, -count);
  }
  return {
    blocks: blocks.toSpliced(at, removed.length, ...added),
    own: true,
    past,
    gone,
    taken,
    endsNew: own && added.some((block) => !past.has(hash53(block, 0))),
  };
}

/**
 * Follows a body through its states and keeps what this window changed in it.
 * Where somebody else wrote in a stretch of this window, the stretch stays this
 * window's and reads as both of them left it.
 */
export class BodyChangeLog {
  private blocks: readonly string[] = [];
  private readonly stretches: Stretch[] = [];
  private readonly times: Counts = new Map();
  private readonly repeated = new Set<string>();

  /** The body came to read as `next`, written by this window when `own`. */
  read(next: readonly string[], own: boolean): void {
    const replacements = replacementsOf(this.blocks, next);
    for (const { removed } of replacements)
      for (const block of removed) add(this.times, block, -1);
    for (const replacement of replacements) {
      for (const block of replacement.added) {
        add(this.times, block, 1);
        if (this.times.get(block) !== 1) this.repeated.add(block);
      }
      this.replace(replacement, own);
    }
    this.blocks = next;
  }

  /** The changes so far, in a body that reads as `whole` in the end. */
  changesIn(whole: readonly string[]): BodyChanges {
    const end = new BodyChangeLog();
    end.blocks = this.blocks;
    for (const [block, count] of this.times) end.times.set(block, count);
    for (const block of this.repeated) end.repeated.add(block);
    for (const stretch of this.stretches)
      end.stretches.push(
        stretch.own
          ? {
              ...stretch,
              past: new Set(stretch.past),
              gone: new Map(stretch.gone),
              taken: new Map(stretch.taken),
            }
          : stretch,
      );
    end.read(whole, false);
    return { stretches: end.stretches, repeated: end.repeated };
  }

  private replace(replacement: Replacement, own: boolean): void {
    const { from, removed, added } = replacement;
    const { stretches } = this;
    const to = from + removed.length;
    let first = 0;
    let start = 0;
    // An empty stretch at `from` is taken along: what is written where this
    // window deleted belongs to that deletion.
    while (
      first < stretches.length &&
      start < from &&
      start + stretches[first].blocks.length <= from
    ) {
      start += stretches[first].blocks.length;
      first += 1;
    }
    let next = first;
    let end = start;
    while (
      next < stretches.length &&
      (end < to || (end === to && stretches[next].blocks.length === 0))
    ) {
      end += stretches[next].blocks.length;
      next += 1;
    }
    const touched = stretches.slice(first, next);
    const replaced =
      own || touched.some((stretch) => stretch.own)
        ? [
            changeStretch(
              joinStretches(touched),
              from - start,
              replacement,
              own,
            ),
          ]
        : added.map(newStretch);
    stretches.splice(first, touched.length, ...replaced);
  }
}

/**
 * Whether `copy` holds every change this window made. At each place where it
 * changed something, both have to be true:
 *
 * 1. From the nearest fixed block before it to the nearest one after it, the
 *    copy reads exactly as the body does. A fixed block is one this window did
 *    not change, that is not blank, and that the body and the copy have once.
 * 2. No block that only the copy has is one that the window changed or removed
 *    there, or contains a word, a divider or the like that it removed there.
 *
 * A block that the window's last change wrote is in the copy only with that
 * change, so there a word counts as removed only where something was taken
 * away, and not where letters were added to it. Where no block is new, the
 * second point decides alone and a half word counts too.
 *
 * Of two blocks that read the same, it does not matter which one is gone: the
 * copy reads as the window left it. A wrong "false" waits until the copies
 * meet, and a wrong "true" drops a change, so anything unclear is false.
 */
export function copyHoldsChanges(
  { stretches, repeated }: BodyChanges,
  copy: ProseMirrorNode,
): boolean {
  const body = stretches.flatMap(({ blocks, own }) =>
    blocks.map((block) => ({ block, own })),
  );
  const held = blocksOf(copy);
  const inBody = countOf(body.map(({ block }) => block));
  const inCopy = countOf(held);
  const onlyInCopy = [...inCopy.keys()].filter(
    (block) => (inCopy.get(block) ?? 0) > (inBody.get(block) ?? 0),
  );
  const piecesOnlyInCopy = [...new Set(piecesOf(onlyInCopy))];
  const isFixed = (at: number) => {
    if (at < 0 || at >= body.length) return true;
    const { block, own } = body[at];
    return (
      !own &&
      inBody.get(block) === 1 &&
      inCopy.get(block) === 1 &&
      !repeated.has(block) &&
      !isBlank(block)
    );
  };

  let from = 0;
  return stretches.every(({ blocks, past, gone, taken, own, endsNew }) => {
    let left = from - 1;
    let right = from + blocks.length;
    from = right;
    if (!own) return true;
    const removed = endsNew ? taken : gone;
    if (
      onlyInCopy.some(
        (block) => past.has(hash53(block, 0)) && !blocks.includes(block),
      ) ||
      piecesOnlyInCopy.some((piece) => removed.has(piece))
    )
      return false;
    while (!isFixed(left)) left -= 1;
    while (!isFixed(right)) right += 1;
    const start = left < 0 ? -1 : held.indexOf(body[left].block);
    const end =
      right >= body.length ? held.length : held.indexOf(body[right].block);
    return (
      end - start === right - left &&
      body
        .slice(left + 1, right)
        .every(({ block }, offset) => held[start + 1 + offset] === block)
    );
  });
}

/** A markdown body, or null when it is incomplete or cannot be read whole. */
export function readMarkdownBody(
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

/** {@link copyHoldsChanges} for a copy kept as a whole Yjs history. */
export function bodyHoldsChanges(
  artifactId: string,
  changes: BodyChanges,
  copy: Uint8Array,
): boolean {
  const body = readMarkdownBody(artifactId, copy);
  return body !== null && copyHoldsChanges(changes, body);
}
