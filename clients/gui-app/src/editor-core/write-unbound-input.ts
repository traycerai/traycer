import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Mapping, Transform, type Step } from "@tiptap/pm/transform";
import {
  updateYFragment,
  ySyncPluginKey,
  type ProsemirrorBinding,
} from "@tiptap/y-tiptap";
import { documentChangeMap } from "./build-document-swap-transaction";
import type { CollaborationBinding } from "./prepare-collaboration-transaction";
import { readArtifactDocument } from "./read-artifact-document";

type BodyMapping = ProsemirrorBinding["mapping"];

/**
 * Writes `typed`, the steps an editor with no live collaboration binding
 * applied from `base` on, into `binding`, as the editor's own sync writes a
 * keystroke. The binding's changes since `base` are kept: the steps are
 * rebased over them, as collaborative steps are. Returns false when a step
 * could not be placed and was left out.
 */
export function writeUnboundInput(
  binding: CollaborationBinding,
  base: ProseMirrorNode,
  typed: readonly Step[],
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
    rebase.appendMap(typed[index].getMap().invert());
  rebase.appendMap(documentChangeMap(base, now));
  const result = new Transform(now);
  let placedAll = true;
  let mapFrom = typed.length;
  for (const step of typed) {
    const mapped = step.map(rebase.slice(mapFrom));
    mapFrom -= 1;
    if (mapped === null || result.maybeStep(mapped).failed !== null) {
      placedAll = false;
      continue;
    }
    rebase.appendMap(mapped.getMap(), mapFrom);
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
