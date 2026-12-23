import type { Editor, Range } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import type * as Y from "yjs";
import { readCollaborationRebind } from "./artifact-collaboration-rebind";
import { editorRelativeToAbsolutePosition } from "./yjs-editor-positions";

interface AnchorSnapshot {
  readonly range: Range;
  readonly relative:
    | { readonly from: Y.RelativePosition; readonly to: Y.RelativePosition }
    | null
    | undefined;
}
const registeredAnchors = new WeakMap<
  Editor,
  Map<symbol, () => AnchorSnapshot | null>
>();

/** Register a holder's current endpoints; the holder keeps its own typed data. */
export function registerCollaborationAnchor(
  editor: Editor,
  key: symbol,
  read: () => AnchorSnapshot | null,
): () => void {
  let holders = registeredAnchors.get(editor);
  if (holders === undefined) {
    holders = new Map();
    registeredAnchors.set(editor, holders);
  }
  holders.set(key, read);
  const registered = holders;
  return () => {
    registered.delete(key);
    if (registered.size === 0) registeredAnchors.delete(editor);
  };
}

/** Resolve old anchors and map them before the old collaboration view retires. */
export function captureCollaborationAnchors(
  editor: Editor,
  transaction: Transaction,
): void {
  const change = readCollaborationRebind(transaction);
  if (change === undefined) return;
  for (const [key, read] of registeredAnchors.get(editor) ?? []) {
    const anchor = read();
    if (anchor === null) continue;
    const relative = anchor.relative;
    const from =
      relative === null || relative === undefined
        ? anchor.range.from
        : editorRelativeToAbsolutePosition(
            relative.from,
            change.outgoing,
            anchor.range.from,
          );
    const to =
      relative === null || relative === undefined
        ? anchor.range.to
        : editorRelativeToAbsolutePosition(
            relative.to,
            change.outgoing,
            anchor.range.to,
          );
    if (from === null || to === null) {
      change.anchors.set(key, null);
      continue;
    }
    const mappedFrom = transaction.mapping.mapResult(from, 1);
    const mappedTo = transaction.mapping.mapResult(to, -1);
    change.anchors.set(
      key,
      (mappedFrom.deleted && mappedTo.deleted) || mappedFrom.pos >= mappedTo.pos
        ? null
        : { from: mappedFrom.pos, to: mappedTo.pos },
    );
  }
}

/** Retrieve the position resolved on the old binding for this transaction. */
export function translatedCollaborationAnchor(
  transaction: Transaction,
  key: symbol,
  appended: readonly Transaction[],
): Range | null {
  const change = readCollaborationRebind(transaction);
  let range = change?.anchors.get(key) ?? null;
  for (const followup of appended) {
    if (range === null) return null;
    const from = followup.mapping.mapResult(range.from, 1);
    const to = followup.mapping.mapResult(range.to, -1);
    range =
      (from.deleted && to.deleted) || from.pos >= to.pos
        ? null
        : { from: from.pos, to: to.pos };
  }
  return range;
}
