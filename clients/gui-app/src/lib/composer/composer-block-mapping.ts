import type { Transaction } from "@tiptap/pm/state";
import type { JsonContent } from "@traycer/protocol/common/registry";

// The draft store publishes the exact JSON passed by the editor synchronously.
// Make the mapping available to observers of that write only. Never store a
// transaction (and its old documents) in the draft or on the editor.
const writes = new WeakMap<JsonContent, readonly Transaction[]>();

export function withComposerBlockMapping(
  content: JsonContent,
  transaction: Transaction,
  appended: readonly Transaction[],
  write: () => void,
): void {
  writes.set(content, [transaction, ...appended]);
  try {
    write();
  } finally {
    writes.delete(content);
  }
}

export function mapComposerBlocks(
  content: JsonContent,
  index: number,
  count: number,
): number | null {
  const transactions = writes.get(content);
  // Whole-draft replacements have no editor steps. The caller still checks
  // the contents, and supplies the new positions for explicit prepends.
  if (!transactions) return index;
  let current = index;
  for (const { before, mapping, doc } of transactions) {
    if (current + count > before.childCount) return null;
    let first = current;
    let pos = before.resolve(0).posAtIndex(current, 0);
    for (let offset = 0; offset < count; offset++) {
      const block = before.child(current + offset);
      // Follow the original content even if a new paragraph is inserted at
      // its start. All paragraphs in one message must still be contiguous.
      const mapped = mapping.mapResult(block.isLeaf ? pos : pos + 1, 1);
      if (mapped.deleted) return null;
      const next = doc.resolve(mapped.pos).index(0);
      if (offset === 0) first = next;
      else if (next !== first + offset) return null;
      pos += block.nodeSize;
    }
    current = first;
  }
  return current;
}
