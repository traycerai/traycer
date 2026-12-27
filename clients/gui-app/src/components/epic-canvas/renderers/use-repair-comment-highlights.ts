import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { Editor } from "@tiptap/core";
import type { MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { useLayoutEffect, useRef, useState } from "react";
import type { XmlFragment } from "yjs";
import { scanThreadAnchorsFromDoc } from "@/lib/comments/comment-filter-utils";
import { AUTOMATIC_BODY_EDIT_META } from "@/editor-core/automatic-body-edit";

const STARTS_LETTER_OR_NUMBER = /^[\p{L}\p{N}]/u;

function letterOrNumberBefore(text: string, end: number): boolean {
  if (end === 0) return false;
  // V8 can start a $-anchored Unicode match on the second surrogate.
  // Test from the start of the preceding code point instead.
  const width = (text.codePointAt(end - 2) ?? 0) > 0xffff ? 2 : 1;
  return STARTS_LETTER_OR_NUMBER.test(text.slice(end - width, end));
}

function nextQuoteOffset(text: string, quote: string, from: number): number {
  const needsLeftBoundary = STARTS_LETTER_OR_NUMBER.test(quote);
  const needsRightBoundary = letterOrNumberBefore(quote, quote.length);
  for (
    let at = text.indexOf(quote, from);
    at !== -1;
    at = text.indexOf(quote, at + 1)
  ) {
    const end = at + quote.length;
    const after = text.slice(end, end + 2);
    if (
      !(needsLeftBoundary && letterOrNumberBefore(text, at)) &&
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
  readonly updatedAt: number;
  readonly refetch: (options: { cancelRefetch: false }) => Promise<{
    readonly data:
      | { readonly threads: readonly CommentThreadWire[] }
      | undefined;
    readonly dataUpdatedAt: number;
    readonly isSuccess: boolean;
    readonly isStale: boolean;
    readonly isPlaceholderData: boolean;
  }>;
}

interface PendingCommentRead {
  readonly updatedAt: number;
}

interface CompletedCommentRead {
  readonly request: PendingCommentRead;
  readonly updatedAt: number;
}

interface RepairAttempt {
  readonly editor: Editor | null;
  readonly fragment: XmlFragment;
  readonly keys: Set<string>;
  readonly readScope: object | undefined;
  pendingRead: PendingCommentRead | null;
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

async function refreshForRepair(
  staleRead: StaleCommentRead,
  attempt: RepairAttempt,
  onComplete: (read: CompletedCommentRead) => void,
): Promise<void> {
  const request = { updatedAt: staleRead.updatedAt };
  attempt.pendingRead = request;
  try {
    const result = await staleRead.refetch({ cancelRefetch: false });
    if (
      result.isSuccess &&
      !result.isStale &&
      !result.isPlaceholderData &&
      result.data !== undefined &&
      attempt.pendingRead === request
    ) {
      // Let the tile select the current publication again before writing.
      // The response may have arrived after a live lane superseded it.
      onComplete({ request, updatedAt: result.dataUpdatedAt });
      return;
    }
  } catch {
    // A failed read leaves the candidates available for the next own edit.
  }
  if (attempt.pendingRead === request) attempt.pendingRead = null;
}

function attemptForBinding(
  previous: RepairAttempt | null,
  binding: Pick<RepairAttempt, "editor" | "fragment" | "readScope">,
): RepairAttempt {
  if (
    previous?.fragment === binding.fragment &&
    previous.editor === binding.editor &&
    previous.readScope === binding.readScope
  ) {
    return previous;
  }
  if (previous !== null) previous.pendingRead = null;
  return {
    ...binding,
    keys: previous?.fragment === binding.fragment ? previous.keys : new Set(),
    pendingRead: null,
    lastRefreshed: null,
  };
}

function spendCompletedRead(
  attempt: RepairAttempt,
  editor: Editor,
  completedRead: CompletedCommentRead | null,
  {
    threads,
    pollUpdatedAt,
  }: {
    readonly threads: readonly CommentThreadWire[] | null;
    readonly pollUpdatedAt: number | undefined;
  },
): void {
  if (completedRead === null || attempt.pendingRead !== completedRead.request)
    return;
  attempt.pendingRead = null;
  if (threads === null) return;
  // A live lane has no poll timestamp. Otherwise the rendered poll must be
  // at least as new as the refresh that the person's edit joined.
  if (pollUpdatedAt !== undefined && pollUpdatedAt < completedRead.updatedAt)
    return;
  attempt.lastRefreshed = completedRead.request.updatedAt;
  spendRepair(editor, pendingQuotes(threads, attempt.keys), attempt.keys);
}

export function useRepairCommentHighlights({
  editor,
  fragment,
  threads,
  editable,
  ready,
  staleRead,
  pollUpdatedAt,
  readScope,
}: {
  readonly editor: Editor | null;
  readonly fragment: XmlFragment;
  readonly threads: readonly CommentThreadWire[] | null;
  readonly editable: boolean;
  readonly ready?: boolean;
  readonly staleRead?: StaleCommentRead | null;
  readonly pollUpdatedAt?: number;
  readonly readScope?: object;
}): void {
  const currentAttempt = useRef<RepairAttempt | null>(null);
  const [completedRead, setCompletedRead] =
    useState<CompletedCommentRead | null>(null);
  useLayoutEffect(() => {
    return () => {
      if (currentAttempt.current !== null) {
        currentAttempt.current.pendingRead = null;
      }
      currentAttempt.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const attempt = attemptForBinding(currentAttempt.current, {
      editor,
      fragment,
      readScope,
    });
    currentAttempt.current = attempt;
    if (
      !editable ||
      ready === false ||
      !isBoundWritableEditor(editor, fragment)
    ) {
      attempt.pendingRead = null;
      return;
    }
    spendCompletedRead(attempt, editor, completedRead, {
      threads,
      pollUpdatedAt,
    });
    const pending =
      threads === null ? [] : pendingQuotes(threads, attempt.keys);
    const refresh =
      staleRead && attempt.lastRefreshed !== staleRead.updatedAt
        ? staleRead
        : null;
    if (pending.length === 0 && refresh === null) return;
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!isBoundWritableEditor(editor, fragment)) return;
      if (!isOwnDocumentEdit(transaction)) return;
      if (refresh !== null) {
        if (attempt.pendingRead === null) {
          void refreshForRepair(refresh, attempt, setCompletedRead);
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
  }, [
    editor,
    fragment,
    threads,
    editable,
    ready,
    staleRead,
    pollUpdatedAt,
    readScope,
    completedRead,
  ]);
}
