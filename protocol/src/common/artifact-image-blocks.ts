import type { JsonContent } from "./registry";

/**
 * Lifts every image the markdown reader left inside a paragraph or heading out
 * into a block of its own, at the same position.
 *
 * Both artifact schemas (the host's `documentSchema` and the editor's
 * `ArtifactImageNode`) make an image a block, but the reader turns marked's
 * inline image token into an image inside a paragraph everywhere except a
 * paragraph that is one image at the top level. The schema rejects that
 * paragraph, and y-prosemirror deletes a node it cannot build on the first
 * read; the delete cascades up through the list item or table row that is now
 * invalid too, for every peer of the room. Every artifact markdown reader runs
 * its parse through this, so all of them store the same, valid shape.
 *
 * The rules:
 * - The inline content on either side of an image stays in a paragraph (or
 *   heading) of the original's type and attributes; a side with nothing left
 *   is dropped, so an image alone in its paragraph becomes just the image.
 * - Outside a table cell, whitespace and hard breaks at the edges of each side
 *   are dropped: they sat between the text and the image, and no paragraph
 *   edge can hold them. A table cell writes its blocks back onto one line, so
 *   there they are kept and the cell reads back with the same bytes.
 * - A list or task item must open with a paragraph, so an item whose first
 *   block would be an image opens with an empty one.
 */
export function liftArtifactImageBlocks(content: JsonContent): JsonContent {
  const [lifted] = liftNode(content, null, 0);
  return lifted ?? content;
}

const SPLIT_TEXTBLOCK_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
]);

const TABLE_CELL_TYPES: ReadonlySet<string> = new Set([
  "tableCell",
  "tableHeader",
]);

const PARAGRAPH_FIRST_TYPES: ReadonlySet<string> = new Set([
  "listItem",
  "taskItem",
]);

function liftNode(
  node: JsonContent,
  parentType: string | null,
  index: number,
): JsonContent[] {
  const opensItem =
    parentType !== null && PARAGRAPH_FIRST_TYPES.has(parentType) && index === 0;

  if (
    SPLIT_TEXTBLOCK_TYPES.has(node.type ?? "") &&
    node.content?.some(isImage) === true
  ) {
    const blocks = splitAroundImages(
      node,
      parentType !== null && TABLE_CELL_TYPES.has(parentType),
    );
    return opensItem && blocks[0]?.type !== "paragraph"
      ? [{ type: "paragraph" }, ...blocks]
      : blocks;
  }

  if (isImage(node) && opensItem) {
    return [{ type: "paragraph" }, node];
  }

  if (node.content === undefined || node.content.length === 0) return [node];
  const nodeType = node.type ?? null;
  return [
    {
      ...node,
      content: node.content.flatMap((child, childIndex) =>
        liftNode(child, nodeType, childIndex),
      ),
    },
  ];
}

function splitAroundImages(
  node: JsonContent,
  keepEdges: boolean,
): JsonContent[] {
  const blocks: JsonContent[] = [];
  let run: JsonContent[] = [];
  const flushRun = (): void => {
    const side = keepEdges ? run : trimRunEdges(run);
    if (side.length > 0) blocks.push({ ...node, content: side });
    run = [];
  };
  for (const child of node.content ?? []) {
    if (isImage(child)) {
      flushRun();
      blocks.push(child);
    } else {
      run.push(child);
    }
  }
  flushRun();
  return blocks;
}

function trimRunEdges(run: readonly JsonContent[]): JsonContent[] {
  let start = 0;
  let end = run.length;
  while (start < end && isBlankEdge(run[start])) start++;
  while (end > start && isBlankEdge(run[end - 1])) end--;
  const side = run.slice(start, end);
  const first = side[0];
  if (first !== undefined && isTrimmableText(first)) {
    side[0] = { ...first, text: (first.text ?? "").replace(/^[ \t]+/, "") };
  }
  const last = side[side.length - 1];
  if (last !== undefined && isTrimmableText(last)) {
    side[side.length - 1] = {
      ...last,
      text: (last.text ?? "").replace(/[ \t]+$/, ""),
    };
  }
  return side;
}

function isBlankEdge(node: JsonContent): boolean {
  return (
    node.type === "hardBreak" ||
    (isTrimmableText(node) && (node.text ?? "").trim() === "")
  );
}

// Code text keeps its spaces: they are part of the span, not a gap beside it.
function isTrimmableText(node: JsonContent): boolean {
  return (
    node.type === "text" &&
    node.marks?.some((mark) => mark.type === "code") !== true
  );
}

function isImage(node: JsonContent): boolean {
  return node.type === "image";
}
