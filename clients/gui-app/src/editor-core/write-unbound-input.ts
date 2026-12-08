import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  Mapping,
  ReplaceStep,
  Transform,
  replaceStep,
  type Step,
  type StepMap,
} from "@tiptap/pm/transform";
import {
  updateYFragment,
  ySyncPluginKey,
  type ProsemirrorBinding,
} from "@tiptap/y-tiptap";
import { documentChangeMap } from "./build-document-swap-transaction";
import type { CollaborationBinding } from "./prepare-collaboration-transaction";
import { readArtifactDocument } from "./read-artifact-document";

type BodyMapping = ProsemirrorBinding["mapping"];

/** A step an editor applied, with the document it applied to. */
export interface TypedStep {
  readonly step: Step;
  readonly before: ProseMirrorNode;
}

interface Placement {
  /** Maps of the steps placed before the mirror, such as deletions. */
  readonly maps: readonly StepMap[];
  /** The placed counterpart of the typed step, or null if it was left out. */
  readonly mirror: StepMap | null;
  /** False when part of the step could not be placed. */
  readonly complete: boolean;
}

/** The parts of `[from, to)` that `mapping` still finds, in mapped positions. */
function survivingRanges(
  from: number,
  to: number,
  mapping: Mapping,
): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  for (let position = from; position < to; position += 1) {
    const start = mapping.map(position, 1);
    if (mapping.map(position + 1, -1) - start !== 1) continue;
    const last = ranges.at(-1);
    if (last?.to === start) last.to = start + 1;
    else ranges.push({ from: start, to: start + 1 });
  }
  return ranges;
}

/**
 * Places one typed step. A step that deleted text is mapped across anything
 * a peer inserted inside that text, so where the range now holds more than
 * the step deleted, only what is still the person's is deleted and the
 * step's content is inserted after what remains: the peer's words stay.
 */
function placeStep(
  result: Transform,
  { step, before }: TypedStep,
  mapped: Step,
  mapping: Mapping,
): Placement {
  if (
    !(step instanceof ReplaceStep) ||
    !(mapped instanceof ReplaceStep) ||
    step.from === step.to ||
    result.doc
      .slice(mapped.from, mapped.to)
      .content.eq(before.slice(step.from, step.to).content)
  ) {
    const placed = result.maybeStep(mapped).failed === null;
    return {
      maps: [],
      mirror: placed ? mapped.getMap() : null,
      complete: placed,
    };
  }
  const start = result.steps.length;
  let complete = true;
  for (const range of survivingRanges(step.from, step.to, mapping).reverse()) {
    const deletion = replaceStep(result.doc, range.from, range.to);
    if (deletion === null || result.maybeStep(deletion).failed !== null)
      complete = false;
  }
  const maps = result.mapping.maps.slice(start);
  // After the peer's content, so a later step at the word's end, which no
  // mirror recovers, still lands next to the word rather than past the peer.
  const at = result.mapping.slice(start).map(mapped.to, -1);
  const insertion = new ReplaceStep(at, at, step.slice);
  if (result.maybeStep(insertion).failed !== null)
    return { maps, mirror: null, complete: false };
  return { maps, mirror: insertion.getMap(), complete };
}

/**
 * Writes `typed`, the steps an editor with no live collaboration binding
 * applied from `base` on, into `binding`, as the editor's own sync writes a
 * keystroke. The binding's changes since `base` are kept: the steps are
 * rebased over them, as collaborative steps are. Returns false when part of
 * a step could not be placed and was left out.
 */
export function writeUnboundInput(
  binding: CollaborationBinding,
  base: ProseMirrorNode,
  typed: readonly TypedStep[],
): boolean {
  if (typed.length === 0) return true;
  if (binding.doc.isDestroyed) return false;
  const schema = base.type.schema;
  const mapping: BodyMapping = new Map();
  const projection = readArtifactDocument(binding.fragment, schema, {
    omitElements: new Set(),
    trackNode: (element, node) => {
      mapping.set(element, node);
    },
  });
  const now =
    projection.childCount === 0
      ? (projection.type.createAndFill() ?? projection)
      : projection;
  const rebase = new Mapping();
  for (let index = typed.length - 1; index >= 0; index -= 1)
    rebase.appendMap(typed[index].step.getMap().invert());
  rebase.appendMap(documentChangeMap(base, now));
  const result = new Transform(now);
  let placedAll = true;
  let mapFrom = typed.length;
  for (const entry of typed) {
    const toResult = rebase.slice(mapFrom);
    const mapped = entry.step.map(toResult);
    mapFrom -= 1;
    if (mapped === null) {
      placedAll = false;
      continue;
    }
    const placement = placeStep(result, entry, mapped, toResult);
    for (const map of placement.maps) rebase.appendMap(map);
    if (placement.mirror !== null) rebase.appendMap(placement.mirror, mapFrom);
    if (!placement.complete) placedAll = false;
  }
  if (result.docChanged)
    binding.doc.transact(() => {
      updateYFragment(binding.doc, binding.fragment, result.doc, {
        mapping,
        isOMark: new Map(),
      });
    }, ySyncPluginKey);
  return placedAll;
}
