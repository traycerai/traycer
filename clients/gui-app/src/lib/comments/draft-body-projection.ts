import type { Editor, Range } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey, type ProsemirrorBinding } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  editorAbsoluteToRelativePosition,
  editorRelativeToAbsolutePosition,
  editorYjsBinding,
} from "@/editor-core/yjs-editor-positions";
import type { DraftRange } from "@/stores/comments/comment-threads-store";
import { artifactCollaborationRebindKey } from "@/editor-core/artifact-collaboration-rebind";
import { translatedCollaborationAnchor } from "@/editor-core/translate-collaboration-anchor";

export type DraftAnchor = Pick<
  DraftRange,
  "bodyDoc" | "bodyRelativeRange" | "from" | "to" | "quotedText"
>;

type QuotedRange = Range & { readonly quotedText: string };

export function draftRangeTextMatches(
  body: Node,
  { from, to, quotedText }: QuotedRange,
): boolean {
  return (
    from >= 0 &&
    to > from &&
    to <= body.content.size &&
    body.textBetween(from, to, " ") === quotedText
  );
}

export function draftQuoteMatchesBody(body: Node, range: QuotedRange): boolean {
  return (
    range.quotedText.trim().length > 0 && draftRangeTextMatches(body, range)
  );
}

function inwardRelativePosition(
  binding: ProsemirrorBinding,
  position: number,
  association: -1 | 1,
): Y.RelativePosition {
  const relative = editorAbsoluteToRelativePosition(position, binding);
  const absolute = Y.createAbsolutePositionFromRelativePosition(
    relative,
    binding.doc,
  );
  return absolute === null
    ? relative
    : Y.createRelativePositionFromTypeIndex(
        absolute.type,
        absolute.index,
        association,
      );
}

export function captureDraftRelativeRange(
  editor: Editor,
  bodyDoc: Y.Doc,
  { from, to }: Range,
): DraftRange["bodyRelativeRange"] {
  const binding = editorYjsBinding(editor);
  if (binding === null || binding.doc !== bodyDoc) return null;
  // Insertions exactly at either endpoint fall outside the saved quote.
  return {
    from: inwardRelativePosition(binding, from, 1),
    to: inwardRelativePosition(binding, to, -1),
  };
}

function resolveDraftAnchor(
  editor: Editor,
  binding: ProsemirrorBinding,
  draft: DraftAnchor,
): DraftAnchor | null {
  const { bodyRelativeRange, bodyDoc, quotedText } = draft;
  if (
    binding.doc !== bodyDoc ||
    bodyRelativeRange === undefined ||
    bodyRelativeRange === null
  )
    return null;
  const from = editorRelativeToAbsolutePosition(
    bodyRelativeRange.from,
    binding,
    draft.from,
  );
  const to = editorRelativeToAbsolutePosition(
    bodyRelativeRange.to,
    binding,
    draft.to,
  );
  if (
    from === null ||
    to === null ||
    !draftQuoteMatchesBody(editor.state.doc, { from, to, quotedText })
  )
    return null;
  return from === draft.from && to === draft.to
    ? draft
    : { ...draft, from, to };
}

export function remapDraftAnchor(
  editor: Editor,
  draft: DraftAnchor,
  transaction: Transaction,
  options: {
    readonly anchorKey: symbol | undefined;
    readonly appendedTransactions: readonly Transaction[];
  },
): DraftAnchor | null {
  const { anchorKey, appendedTransactions } = options;
  if (transaction.getMeta(artifactCollaborationRebindKey) !== undefined) {
    const binding = editorYjsBinding(editor);
    const range =
      anchorKey === undefined
        ? null
        : translatedCollaborationAnchor(
            transaction,
            anchorKey,
            appendedTransactions,
          );
    if (
      binding === null ||
      range === null ||
      !draftRangeTextMatches(editor.state.doc, {
        ...range,
        quotedText: draft.quotedText,
      })
    )
      return null;
    return {
      ...draft,
      ...range,
      bodyDoc: binding.doc,
      bodyRelativeRange: captureDraftRelativeRange(editor, binding.doc, range),
    };
  }
  if (!transaction.docChanged) return draft;

  if (transaction.getMeta(ySyncPluginKey) !== undefined) {
    const binding = editorYjsBinding(editor);
    return binding === null ? null : resolveDraftAnchor(editor, binding, draft);
  }

  const from = transaction.mapping.map(draft.from, 1);
  const to = transaction.mapping.map(draft.to, -1);
  if (
    !draftRangeTextMatches(editor.state.doc, {
      from,
      to,
      quotedText: draft.quotedText,
    })
  )
    return null;
  return {
    ...draft,
    from,
    to,
    bodyRelativeRange: captureDraftRelativeRange(editor, draft.bodyDoc, {
      from,
      to,
    }),
  };
}
