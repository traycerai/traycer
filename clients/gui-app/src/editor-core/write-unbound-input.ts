import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { Mapping, Transform } from "@tiptap/pm/transform";
import {
  updateYFragment,
  ySyncPluginKey,
  type ProsemirrorBinding,
} from "@tiptap/y-tiptap";
import { buildDocumentSwapTransaction } from "./build-document-swap-transaction";
import type { CollaborationBinding } from "./prepare-collaboration-transaction";
import { readArtifactDocument } from "./read-artifact-document";

type BodyMapping = ProsemirrorBinding["mapping"];

/** The steps that turn `from` into `to`. */
function changesBetween(
  schema: Schema,
  from: ProseMirrorNode,
  to: ProseMirrorNode,
): Transform {
  const swap = buildDocumentSwapTransaction(
    EditorState.create({ schema, doc: from }),
    to,
  );
  if (swap.doc.eq(to)) return swap;
  return new Transform(from).replaceWith(0, from.content.size, to.content);
}

/**
 * Writes what an editor with no live collaboration binding showed beyond
 * `base` into `binding`, as the editor's own sync writes a keystroke. The
 * binding's changes since `base` are kept: the editor's changes are rebased
 * over them, as collaborative steps are.
 */
export function writeUnboundInput(
  binding: CollaborationBinding,
  schema: Schema,
  base: ProseMirrorNode,
  current: ProseMirrorNode,
): void {
  if (binding.doc.isDestroyed || current.eq(base)) return;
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
  const typed = changesBetween(schema, base, current);
  const rebase = new Mapping();
  for (let index = typed.steps.length - 1; index >= 0; index -= 1)
    rebase.appendMap(typed.steps[index].getMap().invert());
  rebase.appendMapping(changesBetween(schema, base, now).mapping);
  const result = new Transform(now);
  let mapFrom = typed.steps.length;
  for (const step of typed.steps) {
    const mapped = step.map(rebase.slice(mapFrom));
    mapFrom -= 1;
    if (mapped !== null && !result.maybeStep(mapped).failed)
      rebase.appendMap(mapped.getMap(), mapFrom);
  }
  if (!result.docChanged) return;
  binding.doc.transact(() => {
    updateYFragment(binding.doc, binding.fragment, result.doc, {
      mapping,
      isOMark: new Map(),
    });
  }, ySyncPluginKey);
}
