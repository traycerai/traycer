import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

/**
 * The window can close before it has an editor. Insert at the saved caret
 * without mounting one. ProseMirror counts a token at each end of a container,
 * one for a leaf and one per UTF-16 unit of text. Keep all other nodes intact,
 * including attachments whose extensions have not loaded yet.
 */
export function insertStartupText(
  draft: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
  },
  text: string,
): { content: JsonContent; selection: DraftSelection } {
  const at = draft.selection?.to;
  let end = 0;
  let last: { node: JsonContent; start: number; end: number } | undefined;
  let found: typeof last;
  function visit(node: JsonContent): void {
    if (node.type === "text") {
      end += node.text?.length ?? 0;
      return;
    }
    const block = node.type === "paragraph" || node.type === "codeBlock";
    end += 1;
    if (!block && node.content === undefined) return;
    const start = end;
    node.content?.forEach(visit);
    if (block) {
      last = { node, start, end };
      if (at !== undefined && at >= start && at <= end) found = last;
    }
    end += 1;
  }
  draft.content.content?.forEach(visit);
  const target = found ?? last;
  const caret = (found ? at : undefined) ?? target?.end ?? end + 1;
  const selection = { from: caret + text.length, to: caret + text.length };
  const inserted = { type: "text", text };
  if (!target) {
    const paragraph = { type: "paragraph", content: [inserted] };
    return {
      content: {
        ...draft.content,
        content: [...(draft.content.content ?? []), paragraph],
      },
      selection,
    };
  }
  function insert(node: JsonContent): JsonContent {
    if (node !== target?.node)
      return node.content
        ? { ...node, content: node.content.map(insert) }
        : node;
    const children = [...(node.content ?? [])];
    let offset = caret - target.start;
    for (const [i, child] of children.entries()) {
      const size = child.text?.length ?? 1;
      if (child.text !== undefined && offset <= size) {
        children[i] = {
          ...child,
          text: child.text.slice(0, offset) + text + child.text.slice(offset),
        };
        return { ...node, content: children };
      }
      if (offset === 0) {
        children.splice(i, 0, inserted);
        return { ...node, content: children };
      }
      offset -= size;
    }
    return { ...node, content: [...children, inserted] };
  }
  return { content: insert(draft.content), selection };
}
