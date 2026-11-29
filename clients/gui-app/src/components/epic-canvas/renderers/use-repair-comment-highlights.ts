import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { Editor } from "@tiptap/core";
import type { MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { useLayoutEffect, useRef } from "react";
import type { XmlFragment } from "yjs";
import { scanThreadAnchorsFromDoc } from "@/lib/comments/comment-filter-utils";
import { AUTOMATIC_BODY_EDIT_META } from "@/editor-core/automatic-body-edit";

const MIN_QUOTE_LENGTH = 16;

interface TextRun {
  readonly from: number;
  readonly text: string;
}

function markableTextRuns(doc: ProseMirrorNode, mark: MarkType): TextRun[] {
  const runs: TextRun[] = [];
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    if (!block.type.allowsMarkType(mark)) return false;
    let from = pos + 1;
    let text = "";
    block.forEach((child, offset) => {
      if (child.isText) {
        if (text.length === 0) from = pos + 1 + offset;
        text += child.text ?? "";
      } else if (text.length > 0) {
        runs.push({ from, text });
        text = "";
      }
    });
    if (text.length > 0) runs.push({ from, text });
    return false;
  });
  return runs;
}

function repairMissingHighlights(
  editor: Editor,
  threads: readonly CommentThreadWire[],
): void {
  const { doc } = editor.state;
  if (!Object.hasOwn(editor.schema.marks, "threadAnchor")) return;
  const mark = editor.schema.marks.threadAnchor;
  const { positions } = scanThreadAnchorsFromDoc(doc);
  const candidates = threads.filter(({ threadId, resolved, data }) => {
    return (
      !resolved &&
      !positions.has(threadId) &&
      data.quotedText !== undefined &&
      data.quotedText.trim().length >= MIN_QUOTE_LENGTH
    );
  });
  if (candidates.length === 0) return;

  // The draft saves textBetween with a space between blocks. Count matches
  // in that projection even where we cannot place a continuous inline mark.
  const documentText = doc.textBetween(0, doc.content.size, " ");
  const runs = markableTextRuns(doc, mark);
  const tr = editor.state.tr;
  for (const { threadId, data } of candidates) {
    const quote = data.quotedText;
    if (quote === undefined) continue;
    const first = documentText.indexOf(quote);
    if (first === -1 || documentText.indexOf(quote, first + 1) !== -1) continue;

    for (const run of runs) {
      const offset = run.text.indexOf(quote);
      if (offset === -1) continue;
      const from = run.from + offset;
      tr.addMark(from, from + quote.length, mark.create({ threadId }));
      break;
    }
  }
  if (tr.docChanged) editor.view.dispatch(tr.setMeta("addToHistory", false));
}

function isOwnDocumentEdit(transaction: Transaction): boolean {
  return (
    transaction.docChanged &&
    !transaction.before.eq(transaction.doc) &&
    transaction.getMeta(ySyncPluginKey) === undefined &&
    transaction.getMeta("addToHistory") !== false &&
    transaction.getMeta(AUTOMATIC_BODY_EDIT_META) !== true
  );
}

export function useRepairCommentHighlights({
  editor,
  fragment,
  threads,
  editable,
}: {
  readonly editor: Editor | null;
  readonly fragment: XmlFragment;
  readonly threads: readonly CommentThreadWire[] | null;
  readonly editable: boolean;
}): void {
  const checkedFragment = useRef<XmlFragment | null>(null);
  useLayoutEffect(() => {
    if (
      editor === null ||
      editor.isDestroyed ||
      !editor.isEditable ||
      !editable ||
      threads === null ||
      threads.length === 0 ||
      checkedFragment.current === fragment
    ) {
      return;
    }
    // A rebind can briefly render with the previous editor instance.
    const binding: unknown = ySyncPluginKey.getState(editor.state);
    if (
      typeof binding !== "object" ||
      binding === null ||
      !("type" in binding) ||
      binding.type !== fragment
    ) {
      return;
    }
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (editor.isDestroyed || !editor.isEditable) return;
      if (!isOwnDocumentEdit(transaction)) return;
      editor.off("transaction", onTransaction);
      checkedFragment.current = fragment;
      repairMissingHighlights(editor, threads);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, fragment, threads, editable]);
}
