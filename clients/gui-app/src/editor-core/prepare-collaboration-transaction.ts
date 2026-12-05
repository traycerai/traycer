import type { Editor } from "@tiptap/core";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import {
  yCursorPlugin,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
} from "@tiptap/y-tiptap";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import type { CollabUser } from "./awareness/derive-collab-user";
import {
  artifactCollaborationRebindKey,
  type CollaborationRebind,
} from "./artifact-collaboration-rebind";
import { editorYjsBinding } from "./yjs-editor-positions";
import { createArtifactCaretAwarenessPlugin } from "./extensions/build-artifact-extensions";
import { readArtifactDocument } from "./read-artifact-document";
import { buildDocumentSwapTransaction } from "./build-document-swap-transaction";

export interface CollaborationBinding {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: Awareness;
}

export interface PreparedCollaborationTransaction {
  readonly transaction: Transaction;
  readonly dispose: () => void;
}

/** Read and validate a successor without changing either Y.Doc. */
export function prepareCollaborationTransaction(
  editor: Editor,
  binding: CollaborationBinding,
  user: CollabUser,
): PreparedCollaborationTransaction | null {
  return prepareGuardedCollaborationTransaction(editor, binding, user, {
    assertFresh: () => {},
    withWriteback: (write) => write(),
  });
}

export function prepareGuardedCollaborationTransaction(
  editor: Editor,
  binding: CollaborationBinding,
  user: CollabUser,
  guards: {
    readonly assertFresh: () => void;
    readonly withWriteback: (write: () => void) => void;
  },
): PreparedCollaborationTransaction | null {
  const { assertFresh, withWriteback } = guards;
  if (editor.isDestroyed || binding.fragment.doc !== binding.doc) return null;
  const outgoing = editorYjsBinding(editor);
  if (outgoing === null) return null;
  const elements = new Map<ProseMirrorNode, Y.XmlElement>();
  const projection = readArtifactDocument(binding.fragment, editor.schema, {
    omitElements: new Set(),
    trackNode: (element, node) => {
      elements.set(node, element);
    },
  });
  const candidate =
    projection.childCount === 0
      ? (projection.type.createAndFill() ?? projection)
      : projection;
  candidate.check();
  const transaction = buildDocumentSwapTransaction(editor.state, candidate);
  if (!transaction.doc.eq(candidate)) return null;
  const mapping = new Map<Y.XmlElement, ProseMirrorNode>();
  const associate = (source: ProseMirrorNode, actual: ProseMirrorNode) => {
    const element = elements.get(source);
    if (element !== undefined) mapping.set(element, actual);
    if (source.childCount !== actual.childCount)
      throw new Error("Successor projection differs from the transaction");
    for (let i = 0; i < source.childCount; i += 1)
      associate(source.child(i), actual.child(i));
  };
  associate(candidate, transaction.doc);
  const sync: unknown = ySyncPlugin(binding.fragment, { mapping });
  const cursor: unknown = yCursorPlugin(binding.awareness, {
    cursorBuilder: (value: Record<string, unknown>) =>
      CollaborationCaret.options.render(value),
    selectionBuilder: (value: Record<string, unknown>) =>
      CollaborationCaret.options.selectionRender(value),
  });
  const undo: unknown = yUndoPlugin();
  if (
    !(sync instanceof Plugin) ||
    !(cursor instanceof Plugin) ||
    !(undo instanceof Plugin)
  )
    return null;
  const delegates: CollaborationRebind = {
    sync,
    undo,
    cursor,
    awareness: createArtifactCaretAwarenessPlugin(
      binding.awareness,
      user,
      editor.storage.collaborationCaret,
    ),
    outgoing,
    assertFresh,
    candidate,
    withWriteback,
    anchors: new Map(),
  };
  transaction.setMeta(artifactCollaborationRebindKey, delegates);
  transaction.setMeta(ySyncPluginKey, { isChangeOrigin: true });
  transaction.setMeta("addToHistory", false);
  return { transaction, dispose: () => {} };
}
