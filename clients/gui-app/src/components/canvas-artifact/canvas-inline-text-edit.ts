import type { HtmlElement } from "@traycer/html-source";
import type { ArtboardEdit } from "@traycer/protocol/host/epic/artboard-edit";
import type { CanvasTextDraftTarget } from "./canvas-board-document";
import type { CanvasSelection } from "./canvas-selection-store";

export const CANVAS_SCRIPT_TEXT_NOTE =
  "This text was changed by a script. Ask the agent to change it.";

/** An edit of one element's text, with the selection it is sent for. */
export interface CanvasRetypeChange {
  readonly selection: CanvasSelection;
  readonly edit: ArtboardEdit;
}

export interface CanvasRetypeTarget extends CanvasTextDraftTarget {
  readonly textNodes?: readonly {
    readonly start: number;
    readonly end: number;
    readonly text: string;
    readonly index: number;
    readonly element: HtmlElement;
  }[];
}

/** An element's text and the nodes that hold it, or null when it can't be told. */
function elementText(element: HtmlElement): {
  readonly text: string;
  readonly textNodes: NonNullable<CanvasRetypeTarget["textNodes"]>;
} | null {
  const textNodes: NonNullable<CanvasRetypeTarget["textNodes"]>[number][] = [];
  let text = "";
  const visit = (node: HtmlElement): boolean => {
    if (
      !node.isUniqueSource ||
      node.isRawText ||
      node.isVoid ||
      node.endTag === null ||
      node.startTag === null
    )
      return false;
    let index = 0;
    for (const child of node.children) {
      if (child.kind === "element") {
        if (!visit(child)) return false;
      } else if (child.kind === "text") {
        const start = text.length;
        text += child.value;
        textNodes.push({
          start,
          end: text.length,
          text: child.value,
          index,
          element: node,
        });
        index++;
      }
    }
    return true;
  };
  return visit(element) ? { text, textNodes } : null;
}

export function canvasRetypeTarget(
  element: HtmlElement,
): CanvasRetypeTarget | null {
  const found = elementText(element);
  return found === null || found.textNodes.length === 0
    ? null
    : { ...found, textNodeIndex: null };
}

/** Whether the element's whole text is `text`; an emptied one has none left. */
export function canvasElementHasText(
  element: HtmlElement,
  text: string,
): boolean {
  return elementText(element)?.text === text;
}

export function canvasRetypeEdit(
  target: CanvasRetypeTarget,
  value: string,
  selection: CanvasSelection,
): CanvasRetypeChange | null {
  if (value === target.text) return null;
  if (target.textNodes === undefined)
    return {
      selection,
      edit:
        target.textNodeIndex === null
          ? { kind: "set-text-content", text: value }
          : {
              kind: "set-text-node",
              index: target.textNodeIndex,
              text: value,
              expectedText: target.text,
            },
    };
  let start = 0;
  while (
    start < target.text.length &&
    start < value.length &&
    target.text[start] === value[start]
  )
    start++;
  let end = target.text.length;
  let replacementEnd = value.length;
  while (
    end > start &&
    replacementEnd > start &&
    target.text[end - 1] === value[replacementEnd - 1]
  ) {
    end--;
    replacementEnd--;
  }
  // A replacement across inline boundaries has no unambiguous formatting owner.
  const matches = target.textNodes.filter(
    (node) => start >= node.start && end <= node.end,
  );
  if (matches.length !== 1) return null;
  const node = matches[0];
  const marker = node.element.startTag?.start;
  if (marker === undefined) return null;
  return {
    selection: {
      ...selection,
      element: {
        ...selection.element,
        marker,
        tid: node.element.effectiveTid,
        tagName: node.element.tagName,
        generated: false,
      },
    },
    edit: {
      kind: "set-text-node",
      index: node.index,
      expectedText: node.text,
      text:
        node.text.slice(0, start - node.start) +
        value.slice(start, replacementEnd) +
        node.text.slice(end - node.start),
    },
  };
}

/** The change that puts back the text `change` replaced. */
export function canvasRetypeReversal(
  change: CanvasRetypeChange,
): CanvasRetypeChange | null {
  const { selection, edit } = change;
  if (edit.kind !== "set-text-node") return null;
  return {
    selection,
    edit: { ...edit, expectedText: edit.text, text: edit.expectedText },
  };
}
