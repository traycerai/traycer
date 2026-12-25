import type { JsonContent } from "@traycer/protocol/common/registry";
import { isRtl, portions } from "../../../chat/markdown/flow";
import {
  BOLD,
  CODE,
  COMMENTED,
  ITALIC,
  STRIKE,
  UNDERLINE,
  type Block,
  type Cell,
  type Inline,
  type ListItem,
} from "../../../chat/markdown/types";
import { attribute, mentionLabel, nodeText, numberAttribute } from "./node";

const MARKS: Readonly<Record<string, number>> = {
  bold: BOLD,
  italic: ITALIC,
  strike: STRIKE,
  code: CODE,
  underline: UNDERLINE,
};

/** Names a picture kept with the artifact, in place of a web address. */
export const ATTACHED = "attachment:";

/** Whether a comment is still open, so its words are marked. */
type Open = (threadId: string) => boolean;

function inlinesOf(nodes: readonly JsonContent[], open: Open): Inline[] {
  return nodes.flatMap((node): Inline[] => {
    let marks = 0;
    let href: string | null = null;
    let thread: string | null = null;
    for (const { type, attrs } of node.marks ?? []) {
      marks |= MARKS[type] ?? 0;
      if (type === "link" && typeof attrs?.href === "string") href = attrs.href;
      if (type === "threadAnchor" && typeof attrs?.threadId === "string")
        thread = attrs.threadId;
    }
    switch (node.type) {
      case "text":
        if (thread !== null && open(thread)) marks |= COMMENTED;
        return node.text
          ? [{ kind: "text", text: node.text, marks, href, thread }]
          : [];
      case "hardBreak":
        return [{ kind: "text", text: "\n", marks: 0, href: null }];
      case "mention":
        return [{ kind: "text", text: mentionLabel(node), marks, href }];
      default:
        return inlinesOf(node.content ?? [], open);
    }
  });
}

const itemNodes = new WeakMap<ListItem, JsonContent>();

/** The node a drawn list item stands for. */
export function itemNode(item: ListItem): JsonContent | null {
  return itemNodes.get(item) ?? null;
}

function itemsOf(node: JsonContent, open: Open): ListItem[] {
  return (node.content ?? []).map((content) => {
    const item = {
      checked:
        content.type === "taskItem" ? content.attrs?.checked === true : null,
      blocks: blocksOf(content.content ?? [], open),
    };
    itemNodes.set(item, content);
    return item;
  });
}

function cellsOf(row: JsonContent, open: Open): Cell[] {
  return (row.content ?? []).map((cell) => ({
    blocks: blocksOf(cell.content ?? [], open),
    text: nodeText(cell),
  }));
}

function blocksOf(nodes: readonly JsonContent[], open: Open): Block[] {
  return nodes.flatMap((node): Block[] => {
    const children = node.content ?? [];
    switch (node.type) {
      case "paragraph":
        return portions(inlinesOf(children, open)).map((inlines) => ({
          kind: "paragraph",
          inlines,
          align: null,
          rtl: isRtl(inlines),
        }));
      case "heading": {
        const inlines = inlinesOf(children, open);
        return [
          {
            kind: "heading",
            depth: numberAttribute(node, "level") ?? 1,
            inlines,
            align: null,
            rtl: isRtl(inlines),
          },
        ];
      }
      case "bulletList":
      case "taskList":
      case "orderedList":
        return [
          {
            kind: "list",
            start:
              node.type === "orderedList"
                ? (numberAttribute(node, "start") ?? 1)
                : null,
            loose: false,
            rtl: false,
            items: itemsOf(node, open),
          },
        ];
      case "blockquote":
        return [{ kind: "quote", blocks: blocksOf(children, open) }];
      case "codeBlock":
        return [
          {
            kind: "code",
            language: attribute(node, "language"),
            text: nodeText(node),
            open: false,
          },
        ];
      case "mermaidBlock":
        return [
          { kind: "diagram", source: attribute(node, "code"), open: false },
        ];
      case "uiPreviewBlock":
        return [
          {
            kind: "wireframe",
            source: attribute(node, "htmlContent"),
            open: node.attrs?.isCompleteHtml === false,
          },
        ];
      case "image": {
        const hash = attribute(node, "attachmentHash");
        return [
          {
            kind: "pictures",
            pictures: [
              {
                src: hash === "" ? attribute(node, "src") : ATTACHED + hash,
                alt: attribute(node, "alt"),
                href: null,
                width: null,
                height: null,
              },
            ],
          },
        ];
      }
      case "horizontalRule":
        return [{ kind: "rule" }];
      case "table": {
        const headed =
          children[0]?.content?.every(({ type }) => type === "tableHeader") ===
          true;
        const rows = children.map((row) => cellsOf(row, open));
        return [
          {
            kind: "table",
            table: {
              align: (rows[0] ?? []).map(() => null),
              head: headed ? rows[0] : [],
              rows: headed ? rows.slice(1) : rows,
            },
          },
        ];
      }
      default:
        return blocksOf(children, open);
    }
  });
}

interface Drawn {
  /** The open comments the blocks were made with. */
  readonly marked: string;
  readonly blocks: readonly Block[];
}
const drawn = new WeakMap<JsonContent, Drawn>();

/**
 * What a top-level node draws. The same node with the same open comments gives
 * the same blocks.
 */
export function nodeBlocks(
  node: JsonContent,
  open: ReadonlySet<string>,
): readonly Block[] {
  const marked = threadsIn(node)
    .filter((id) => open.has(id))
    .join(" ");
  const held = drawn.get(node);
  if (held?.marked === marked) return held.blocks;
  const blocks = blocksOf([node], (id) => open.has(id));
  drawn.set(node, { marked, blocks });
  return blocks;
}

const anchored = new WeakMap<JsonContent, readonly string[]>();

/** The comment threads anchored in a node, in the order they appear. */
export function threadsIn(node: JsonContent): readonly string[] {
  const held = anchored.get(node);
  if (held !== undefined) return held;
  const found = new Set<string>();
  const visit = (at: JsonContent): void => {
    for (const { type, attrs } of at.marks ?? [])
      if (type === "threadAnchor" && typeof attrs?.threadId === "string")
        found.add(attrs.threadId);
    at.content?.forEach(visit);
  };
  visit(node);
  const ids = [...found];
  anchored.set(node, ids);
  return ids;
}
