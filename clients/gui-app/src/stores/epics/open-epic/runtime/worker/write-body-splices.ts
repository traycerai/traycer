import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { ReplaceStep, type Step } from "@tiptap/pm/transform";
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

type ReplayMetadata = Parameters<typeof updateYFragment>[3];

function children(node: ProseMirrorNode): ProseMirrorNode[] {
  const result: ProseMirrorNode[] = [];
  node.forEach((child) => result.push(child));
  return result;
}

function updateAttributes(element: Y.XmlElement, next: ProseMirrorNode): void {
  const previous = element.getAttributes();
  for (const [key, value] of Object.entries(next.attrs)) {
    if (value === null || value === undefined) {
      if (Object.hasOwn(previous, key)) element.removeAttribute(key);
    } else if (previous[key] !== value && key !== "ychange") {
      // Yjs accepts the schema's JSON attribute values at runtime.
      element.setAttribute(key, value as string);
    }
  }
  for (const key of Object.keys(previous))
    if (!Object.hasOwn(next.attrs, key)) element.removeAttribute(key);
}

interface BlockWriter {
  readonly doc: Y.Doc;
  readonly meta: ReplayMetadata;
  readonly counterparts: ReadonlyMap<ProseMirrorNode, ProseMirrorNode>;
}

/** Update a proved block in place; containers recurse, textblocks are leaves. */
function updateBlock(
  writer: BlockWriter,
  element: Y.XmlElement,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): boolean {
  if (before === after) return true;
  if (element.nodeName !== after.type.name) return false;
  if (after.isTextblock || after.isLeaf) {
    updateYFragment(writer.doc, element, after, writer.meta);
    return true;
  }
  updateAttributes(element, after);
  return writeChildren(writer, element, before, after);
}

function alreadyOrdered(candidates: readonly (number | null)[]): boolean {
  let last = -1;
  for (const value of candidates) {
    if (value === null) continue;
    if (value <= last) return false;
    last = value;
  }
  return true;
}

/** Prefer the longest stable order; ties retain the earliest seed indices. */
function longestOrderedCounterparts(
  candidates: readonly (number | null)[],
): (number | null)[] {
  if (alreadyOrdered(candidates)) return [...candidates];
  const lengths: number[] = candidates.map((value) => (value === null ? 0 : 1));
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const value = candidates[index];
    if (value === null) continue;
    for (let next = index + 1; next < candidates.length; next += 1) {
      const later = candidates[next];
      if (later !== null && later > value)
        lengths[index] = Math.max(lengths[index], 1 + lengths[next]);
    }
  }
  const result: (number | null)[] = candidates.map(() => null);
  let remaining = lengths.reduce((best, length) => Math.max(best, length), 0);
  let from = 0;
  let previous = -1;
  while (remaining > 0) {
    let selected = -1;
    let smallest = Number.POSITIVE_INFINITY;
    for (let index = from; index < candidates.length; index += 1) {
      const value = candidates[index];
      if (
        value !== null &&
        value > previous &&
        value < smallest &&
        lengths[index] >= remaining
      ) {
        selected = index;
        smallest = value;
      }
    }
    if (selected < 0) break;
    result[selected] = smallest;
    previous = smallest;
    from = selected + 1;
    remaining -= 1;
  }
  return result;
}

/** Apply deletes, inserts and proved in-place updates as separate Yjs writes. */
function writeChildren(
  writer: BlockWriter,
  parent: Y.XmlFragment,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): boolean {
  const old = children(before);
  const desired = children(after);
  const oldY = parent.toArray();
  if (
    oldY.length !== old.length ||
    oldY.some((node) => !(node instanceof Y.XmlElement))
  )
    return false;
  const indices = new Map<ProseMirrorNode, number>();
  old.forEach((node, index) =>
    indices.set(node, indices.has(node) ? -1 : index),
  );
  const candidates = desired.map((node) => {
    const index = indices.has(node)
      ? indices.get(node)
      : indices.get(writer.counterparts.get(node) ?? node);
    return index !== undefined && index >= 0 ? index : null;
  });
  const matched = longestOrderedCounterparts(candidates);
  const claimed = new Set(
    matched.filter((index): index is number => index !== null),
  );
  for (let index = old.length - 1; index >= 0; index -= 1)
    if (!claimed.has(index)) parent.delete(index, 1);
  for (let index = 0; index < desired.length; index += 1) {
    const source = matched[index];
    const block = desired[index];
    if (source === null) {
      const element = new Y.XmlElement(block.type.name);
      parent.insert(index, [element]);
      updateYFragment(writer.doc, element, block, writer.meta);
      continue;
    }
    const element = oldY[source];
    if (
      !(element instanceof Y.XmlElement) ||
      parent.get(index) !== element ||
      !updateBlock(writer, element, old[source], block)
    )
      return false;
  }
  return true;
}

/** Serialize the exact placement one closed splice at a time. */
export function writeBodySplices({
  doc,
  fragment,
  seed,
  steps,
  counterparts,
  meta,
}: {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly seed: ProseMirrorNode;
  readonly steps: readonly Step[];
  readonly counterparts: ReadonlyMap<ProseMirrorNode, ProseMirrorNode>;
  readonly meta: ReplayMetadata;
}): boolean {
  let current = seed;
  const writer = { doc, meta, counterparts };
  for (const step of steps) {
    if (
      !(step instanceof ReplaceStep) ||
      step.slice.openStart !== 0 ||
      step.slice.openEnd !== 0
    )
      return false;
    const next = step.apply(current).doc;
    if (next === null || !writeChildren(writer, fragment, current, next))
      return false;
    current = next;
  }
  return true;
}
