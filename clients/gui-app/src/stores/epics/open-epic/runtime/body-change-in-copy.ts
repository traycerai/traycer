import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { diffArrays } from "diff";
import * as Y from "yjs";
import { artifactProofSchema } from "./worker/artifact-replay-schema";
import { readArtifactBodyReplayProof } from "./worker/stage-artifact-body-replay";

/** A run of blocks of a body. `own` is set where this window wrote or deleted. */
interface Stretch {
  readonly blocks: readonly string[];
  /** Every block that stood here in an earlier state. */
  readonly past: readonly string[];
  /** How often each {@link piecesOf piece} stood here at most at one time. */
  readonly most: ReadonlyMap<string, number>;
  readonly own: boolean;
}

/** The changes one window made to a body. */
export interface BodyChanges {
  /** The whole body, cut where this window changed it. */
  readonly stretches: readonly Stretch[];
  /** Every block that stood more than once in the body at one time. */
  readonly repeated: ReadonlySet<string>;
}

/** A body before and after an edit of this window. */
export interface BodyEdit {
  readonly before: ProseMirrorNode;
  readonly after: ProseMirrorNode;
}

/** The top-level blocks of a body. A whole list, table or quote is one. */
function blocksOf(body: ProseMirrorNode): readonly string[] {
  return body.children.map((block) => JSON.stringify(block.toJSON()));
}

/** How often each value is in `values`. */
function countOf(values: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

interface BlockJson {
  readonly type: string;
  readonly text?: string;
  readonly content?: readonly BlockJson[];
}

function readBlock(block: string): BlockJson {
  return JSON.parse(block) as BlockJson;
}

function isBlank(block: string): boolean {
  const { type, content } = readBlock(block);
  return type === "paragraph" && content === undefined;
}

/** The words of some blocks, and the type of each node without content. */
function piecesOf(blocks: readonly string[]): readonly string[] {
  const pieces: string[] = [];
  const visit = ({ type, content }: BlockJson) => {
    if (content === undefined) {
      pieces.push(`<${type}>`);
      return;
    }
    const text = content.map((child) => child.text ?? " ").join("");
    pieces.push(...(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []));
    for (const child of content) if (child.text === undefined) visit(child);
  };
  for (const block of blocks) visit(readBlock(block));
  return pieces;
}

/** The most of each piece at one time, for stretches that became `blocks`. */
function mostOf(
  touched: readonly Stretch[],
  blocks: readonly string[],
): ReadonlyMap<string, number> {
  const most = new Map<string, number>();
  for (const stretch of touched)
    for (const [piece, count] of stretch.most)
      most.set(piece, (most.get(piece) ?? 0) + count);
  for (const [piece, count] of countOf(piecesOf(blocks)))
    most.set(piece, Math.max(most.get(piece) ?? 0, count));
  return most;
}

/** `stretches` after `from` to `to` of their blocks came to read as `added`. */
function replaceBlocks(
  stretches: readonly Stretch[],
  { from, to }: { readonly from: number; readonly to: number },
  added: readonly string[],
  own: boolean,
): readonly Stretch[] {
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
  const read = touched.flatMap(({ blocks }) => blocks);
  const blocks = [
    ...read.slice(0, from - start),
    ...added,
    ...read.slice(to - start),
  ];
  const isOwn = own || touched.some((stretch) => stretch.own);
  const replaced: readonly Stretch[] = isOwn
    ? [
        {
          blocks,
          past: touched.flatMap(({ past, blocks: was }) => [...past, ...was]),
          most: mostOf(touched, blocks),
          own: true,
        },
      ]
    : blocks.map((block) => ({
        blocks: [block],
        past: [],
        most: countOf(piecesOf([block])),
        own: false,
      }));
  return [...stretches.slice(0, first), ...replaced, ...stretches.slice(next)];
}

/**
 * `stretches` after the body came to read as `next`. Where somebody else wrote
 * in a stretch of this window, the stretch stays this window's and reads as
 * both of them left it.
 */
function afterEdit(
  stretches: readonly Stretch[],
  next: readonly string[],
  own: boolean,
): readonly Stretch[] {
  const current = stretches.flatMap(({ blocks }) => blocks);
  let result = stretches;
  let at = 0;
  for (const { value, added, removed } of diffArrays(current, [...next])) {
    if (removed)
      result = replaceBlocks(
        result,
        { from: at, to: at + value.length },
        [],
        own,
      );
    if (added) result = replaceBlocks(result, { from: at, to: at }, value, own);
    if (!removed) at += value.length;
  }
  return result;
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
  const repeated = new Set<string>();
  const read = (body: ProseMirrorNode, own: boolean) => {
    const blocks = blocksOf(body);
    const count = countOf(blocks);
    for (const [block, times] of count) if (times > 1) repeated.add(block);
    stretches = afterEdit(stretches, blocks, own);
  };
  for (const { before, after } of edits) {
    read(before, false);
    read(after, true);
  }
  read(whole, false);
  return { stretches, repeated };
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
  const onlyInCopy = new Set(
    held.filter((block) => (inCopy.get(block) ?? 0) > (inBody.get(block) ?? 0)),
  );
  const piecesOnlyInCopy = new Set(piecesOf([...onlyInCopy]));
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
  return stretches.every(({ blocks, past, most, own }) => {
    let left = from - 1;
    let right = from + blocks.length;
    from = right;
    if (!own) return true;
    const pieces = countOf(piecesOf(blocks));
    const removedIsInCopy =
      past.some((block) => !blocks.includes(block) && onlyInCopy.has(block)) ||
      [...most].some(
        ([piece, count]) =>
          count > (pieces.get(piece) ?? 0) && piecesOnlyInCopy.has(piece),
      );
    if (removedIsInCopy) return false;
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
