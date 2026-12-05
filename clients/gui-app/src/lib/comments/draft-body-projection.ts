import type { Editor, Range } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import {
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
  type ProsemirrorBinding,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  editorAbsoluteToRelativePosition,
  editorYjsBinding,
} from "@/editor-core/yjs-editor-positions";
import type { DraftRange } from "@/stores/comments/comment-threads-store";
import { carrySelection } from "@/editor-core/carry-selection";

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

/** Find a unique quoted range, including the spaces between text blocks. */
export function findUniqueDraftQuote(body: Node, quote: string): Range | null {
  if (quote.trim().length === 0) return null;
  const chars: string[] = [];
  const positions: Range[] = [];
  let firstBlock = true;
  let previousBlockEnd = 0;
  body.descendants((node, pos) => {
    let text = "";
    if (node.isText) text = node.text ?? "";
    else if (node.isLeaf) text = node.type.spec.leafText?.(node) ?? "";
    if (node.isBlock && (node.isTextblock || (node.isLeaf && text !== ""))) {
      if (!firstBlock) {
        chars.push(" ");
        positions.push({ from: previousBlockEnd, to: pos + 1 });
      }
      firstBlock = false;
      previousBlockEnd = pos + node.nodeSize - 1;
    }
    for (let index = 0; index < text.length; index += 1) {
      chars.push(text[index]);
      positions.push(
        node.isText
          ? { from: pos + index, to: pos + index + 1 }
          : { from: pos, to: pos + node.nodeSize },
      );
    }
    return true;
  });
  const text = chars.join("");
  let match: Range | null = null;
  for (
    let start = text.indexOf(quote);
    start !== -1;
    start = text.indexOf(quote, start + 1)
  ) {
    const first = positions.at(start);
    const last = positions.at(start + quote.length - 1);
    if (first === undefined || last === undefined) continue;
    const candidate = { from: first.from, to: last.to };
    if (!draftQuoteMatchesBody(body, { ...candidate, quotedText: quote }))
      continue;
    if (match !== null) return null;
    match = candidate;
  }
  return match;
}

export function carryDraftQuote(
  previous: Node,
  next: Node,
  draft: QuotedRange,
): Range | null {
  if (draftQuoteMatchesBody(previous, draft)) {
    if (
      findUniqueDraftQuote(previous, draft.quotedText) === null &&
      findUniqueDraftQuote(next, draft.quotedText) !== null
    )
      return null;
    const selection = TextSelection.create(previous, draft.from, draft.to);
    const mapped = carrySelection(selection, previous, next);
    const candidate = { from: mapped.from, to: mapped.to };
    if (
      draftQuoteMatchesBody(next, {
        ...candidate,
        quotedText: draft.quotedText,
      })
    )
      return candidate;
    // A unique successor hit may be a different occurrence from the one
    // selected in the outgoing document. Keep the draft unresolved instead.
    if (findUniqueDraftQuote(previous, draft.quotedText) === null) return null;
  }
  return findUniqueDraftQuote(next, draft.quotedText);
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
  const { doc, type, mapping } = binding;
  const from = relativePositionToAbsolutePosition(
    doc,
    type,
    bodyRelativeRange.from,
    mapping,
  );
  const to = relativePositionToAbsolutePosition(
    doc,
    type,
    bodyRelativeRange.to,
    mapping,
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
): DraftAnchor | null {
  if (!transaction.docChanged) return draft;

  if (transaction.getMeta(ySyncPluginKey) !== undefined) {
    const binding = editorYjsBinding(editor);
    if (binding === null) return null;
    const resolved = resolveDraftAnchor(editor, binding, draft);
    if (resolved !== null) return resolved;
    // y-prosemirror can reject a valid relative position at the start of the
    // document. Recover only when both original Yjs endpoints still identify
    // the independently mapped quote, rather than selecting a matching twin.
    if (
      binding.doc !== draft.bodyDoc ||
      draft.bodyRelativeRange === null ||
      draft.bodyRelativeRange === undefined
    )
      return null;
    const candidate = carryDraftQuote(
      transaction.before,
      transaction.doc,
      draft,
    );
    if (candidate === null) return null;
    const matchesEndpoint = (relative: Y.RelativePosition, pos: number) => {
      const saved = Y.createAbsolutePositionFromRelativePosition(
        relative,
        binding.doc,
      );
      const mapped = Y.createAbsolutePositionFromRelativePosition(
        editorAbsoluteToRelativePosition(pos, binding),
        binding.doc,
      );
      return (
        saved !== null &&
        mapped !== null &&
        saved.type === mapped.type &&
        saved.index === mapped.index
      );
    };
    if (
      !matchesEndpoint(draft.bodyRelativeRange.from, candidate.from) ||
      !matchesEndpoint(draft.bodyRelativeRange.to, candidate.to)
    )
      return null;
    return { ...draft, ...candidate };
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
