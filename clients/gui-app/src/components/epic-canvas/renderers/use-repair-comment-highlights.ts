import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { Editor } from "@tiptap/core";
import type { MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { useLayoutEffect, useRef } from "react";
import type { XmlFragment } from "yjs";
import { scanThreadAnchorsFromDoc } from "@/lib/comments/comment-filter-utils";
import { AUTOMATIC_BODY_EDIT_META } from "@/editor-core/automatic-body-edit";

const STARTS_LETTER_OR_NUMBER = /^[\p{L}\p{N}]/u;
const ENDS_LETTER_OR_NUMBER = /[\p{L}\p{N}]$/u;

function nextQuoteOffset(text: string, quote: string, from: number): number {
  const needsLeftBoundary = STARTS_LETTER_OR_NUMBER.test(quote);
  const needsRightBoundary = ENDS_LETTER_OR_NUMBER.test(quote);
  for (
    let at = text.indexOf(quote, from);
    at !== -1;
    at = text.indexOf(quote, at + 1)
  ) {
    const end = at + quote.length;
    // A neighboring Unicode code point can take two UTF-16 positions.
    const before = text.slice(Math.max(0, at - 2), at);
    const after = text.slice(end, end + 2);
    if (
      !(needsLeftBoundary && ENDS_LETTER_OR_NUMBER.test(before)) &&
      !(needsRightBoundary && STARTS_LETTER_OR_NUMBER.test(after))
    ) {
      return at;
    }
  }
  return -1;
}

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

interface QuoteCandidate {
  readonly threadId: string;
  readonly quote: string;
  readonly key: string;
}

function pendingQuotes(
  threads: readonly CommentThreadWire[],
  attempted: ReadonlySet<string>,
): QuoteCandidate[] {
  const candidates: QuoteCandidate[] = [];
  for (const { threadId, resolved, data } of threads) {
    const quote = data.quotedText;
    if (resolved || quote === undefined || quote.trim().length === 0) continue;
    const key = JSON.stringify([threadId, quote]);
    if (!attempted.has(key)) candidates.push({ threadId, quote, key });
  }
  return candidates;
}

function repairMissingHighlights(
  editor: Editor,
  pending: readonly QuoteCandidate[],
): void {
  const { doc } = editor.state;
  if (!Object.hasOwn(editor.schema.marks, "threadAnchor")) return;
  const mark = editor.schema.marks.threadAnchor;
  const { positions } = scanThreadAnchorsFromDoc(doc);
  const candidates = pending.filter(({ threadId }) => !positions.has(threadId));
  if (candidates.length === 0) return;

  // The draft saves textBetween with a space between blocks. Count matches
  // in that projection even where we cannot place a continuous inline mark.
  const documentText = doc.textBetween(0, doc.content.size, " ");
  const runs = markableTextRuns(doc, mark);
  const tr = editor.state.tr;
  for (const { threadId, quote } of candidates) {
    const first = nextQuoteOffset(documentText, quote, 0);
    if (first === -1 || nextQuoteOffset(documentText, quote, first + 1) !== -1)
      continue;

    for (const run of runs) {
      if (nextQuoteOffset(run.text, quote, 0) === -1) continue;
      // Map the sole eligible occurrence back to a run using the same text
      // projection. This also rejects matches crossing a block or inline atom.
      const runStart = doc.textBetween(0, run.from + 1, " ").length - 1;
      const offset = first - runStart;
      if (offset < 0 || !run.text.startsWith(quote, offset)) continue;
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

export interface StaleCommentRead {
  readonly threads: readonly CommentThreadWire[];
  readonly updatedAt: number;
  readonly refetch: (options: { cancelRefetch: false }) => Promise<{
    readonly data:
      | { readonly threads: readonly CommentThreadWire[] }
      | undefined;
    readonly isSuccess: boolean;
    readonly isStale: boolean;
    readonly isPlaceholderData: boolean;
  }>;
}

interface RepairAttempt {
  readonly fragment: XmlFragment;
  readonly keys: Set<string>;
  editor: Editor | null;
  refreshing: boolean;
  lastRefreshed: number | null;
}

function isBoundWritableEditor(
  editor: Editor | null,
  fragment: XmlFragment,
): editor is Editor {
  if (editor === null || editor.isDestroyed || !editor.isEditable) return false;
  // A rebind can briefly render with the previous editor instance.
  const binding: unknown = ySyncPluginKey.getState(editor.state);
  return (
    typeof binding === "object" &&
    binding !== null &&
    "type" in binding &&
    binding.type === fragment
  );
}

function spendRepair(
  editor: Editor,
  pending: readonly QuoteCandidate[],
  attempted: Set<string>,
): void {
  const unseen = pending.filter(({ key }) => !attempted.has(key));
  if (unseen.length === 0) return;
  for (const { key } of unseen) attempted.add(key);
  repairMissingHighlights(editor, unseen);
}

async function repairAfterCurrentRead(
  editor: Editor,
  staleRead: StaleCommentRead,
  attempt: RepairAttempt,
  isCurrent: () => boolean,
): Promise<void> {
  attempt.refreshing = true;
  try {
    const result = await staleRead.refetch({ cancelRefetch: false });
    if (
      !isCurrent() ||
      attempt.editor !== editor ||
      !isBoundWritableEditor(editor, attempt.fragment) ||
      !result.isSuccess ||
      result.isStale ||
      result.isPlaceholderData ||
      result.data === undefined
    ) {
      return;
    }
    const pending = pendingQuotes(result.data.threads, attempt.keys);
    attempt.lastRefreshed = staleRead.updatedAt;
    if (pending.length > 0) spendRepair(editor, pending, attempt.keys);
  } catch {
    // A failed read leaves the candidates available for the next own edit.
  } finally {
    attempt.refreshing = false;
  }
}

export function useRepairCommentHighlights({
  editor,
  fragment,
  threads,
  editable,
  ready,
  staleRead,
}: {
  readonly editor: Editor | null;
  readonly fragment: XmlFragment;
  readonly threads: readonly CommentThreadWire[] | null;
  readonly editable: boolean;
  readonly ready?: boolean;
  readonly staleRead?: StaleCommentRead | null;
}): void {
  const currentAttempt = useRef<RepairAttempt | null>(null);
  useLayoutEffect(() => {
    return () => {
      currentAttempt.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (currentAttempt.current?.fragment !== fragment) {
      currentAttempt.current = {
        fragment,
        keys: new Set(),
        editor: null,
        refreshing: false,
        lastRefreshed: null,
      };
    }
    const attempt = currentAttempt.current;
    attempt.editor = null;
    if (
      !editable ||
      ready === false ||
      !isBoundWritableEditor(editor, fragment)
    )
      return;
    attempt.editor = editor;
    const candidates = threads ?? staleRead?.threads;
    if (candidates === undefined) return;
    const pending = pendingQuotes(candidates, attempt.keys);
    if (pending.length === 0) return;
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (editor.isDestroyed || !editor.isEditable) return;
      if (!isOwnDocumentEdit(transaction)) return;
      if (threads === null) {
        if (
          staleRead !== null &&
          staleRead !== undefined &&
          !attempt.refreshing &&
          attempt.lastRefreshed !== staleRead.updatedAt &&
          pending.some(({ key }) => !attempt.keys.has(key))
        ) {
          void repairAfterCurrentRead(
            editor,
            staleRead,
            attempt,
            () => currentAttempt.current === attempt,
          );
        }
        return;
      }
      editor.off("transaction", onTransaction);
      spendRepair(editor, pending, attempt.keys);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, fragment, threads, editable, ready, staleRead]);
}
