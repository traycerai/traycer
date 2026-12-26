import { Extension, type Editor } from "@tiptap/core";
import type { MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  DROPPED_PATH_ATTR,
  droppedPathOfCodeRun,
  droppedPathSchema,
  type DroppedPath,
} from "@traycer/protocol/common/dropped-path";

const DROPPED_PATH_HTML_ATTR = "data-dropped-path";
const COMPOSITION_META = "composition";

/**
 * Lets the composer's inline code keep which file a dropped path names
 * (`droppedPath`), for the agent's text alone: nothing drawn changes. Copying
 * the code carries it to where it is pasted, as a mention's attributes are.
 *
 * It goes as soon as the code no longer reads exactly as the drop inserted it:
 * an edited, partly copied or joined path is another path.
 */
export const DroppedPathExtension = Extension.create({
  name: "droppedPath",
  addGlobalAttributes() {
    return [
      {
        types: ["code"],
        attributes: {
          [DROPPED_PATH_ATTR]: {
            default: null,
            parseHTML: (element: HTMLElement) =>
              droppedPathFromHtml(element.getAttribute(DROPPED_PATH_HTML_ATTR)),
            renderHTML: (attributes: Record<string, unknown>) => {
              const value = attributes[DROPPED_PATH_ATTR];
              return value === null || value === undefined
                ? {}
                : { [DROPPED_PATH_HTML_ATTR]: JSON.stringify(value) };
            },
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("droppedPath"),
        appendTransaction: (transactions, _oldState, newState) => {
          // Redrawing the code would break an input method mid-word. The saved
          // document leaves the file out all the same (`composerDocumentJson`).
          if (
            !transactions.some(
              (transaction) =>
                transaction.docChanged &&
                transaction.getMeta(COMPOSITION_META) === undefined,
            )
          ) {
            return null;
          }
          const { code } = newState.schema.marks;
          const stale = codeRuns(newState.doc, code).filter(isStale);
          if (stale.length === 0) return null;
          return stale.reduce(
            (tr, run) => tr.addMark(run.from, runEnd(run), code.create()),
            newState.tr,
          );
        },
      }),
    ];
  },
});

function droppedPathFromHtml(value: string | null): DroppedPath | null {
  if (value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return droppedPathSchema.safeParse(parsed).data ?? null;
  } catch {
    return null;
  }
}

interface CodeRun {
  readonly from: number;
  readonly pieces: { readonly text: string; readonly droppedPath: unknown }[];
}

/** Every run of inline code in `doc`: code text nodes in a row. */
function codeRuns(doc: ProseMirrorNode, code: MarkType): CodeRun[] {
  const runs: CodeRun[] = [];
  doc.descendants((block, blockPos) => {
    if (!block.isTextblock) return true;
    let open = false;
    block.forEach((child, offset) => {
      const mark = code.isInSet(child.marks);
      if (mark === undefined || child.text === undefined) {
        open = false;
        return;
      }
      if (!open) runs.push({ from: blockPos + 1 + offset, pieces: [] });
      open = true;
      runs[runs.length - 1].pieces.push({
        text: child.text,
        droppedPath: mark.attrs[DROPPED_PATH_ATTR],
      });
    });
    return false;
  });
  return runs;
}

/** Whether `run` records a dropped file under text that does not name it. */
function isStale(run: CodeRun): boolean {
  return (
    run.pieces.some((piece) => piece.droppedPath !== null) &&
    droppedPathOfCodeRun(run.pieces) === null
  );
}

function runEnd(run: CodeRun): number {
  return run.pieces.reduce((end, piece) => end + piece.text.length, run.from);
}

/**
 * The composer's document, where only code that still reads as the drop
 * inserted it names a file. The editor writes every attribute of a mark, so
 * all other code would carry an empty one: it is saved as the bare mark.
 */
export function composerDocumentJson(editor: Editor): JsonContent {
  return withoutStaleDroppedPaths(editor.getJSON());
}

function withoutStaleDroppedPaths(node: JsonContent): JsonContent {
  const { content, marks, text } = node;
  if (content !== undefined) {
    return { ...node, content: content.map(withoutStaleDroppedPaths) };
  }
  if (marks === undefined || text === undefined) return node;
  return {
    ...node,
    marks: marks.map((mark) => {
      const droppedPath = mark.attrs?.[DROPPED_PATH_ATTR];
      return mark.type !== "code" ||
        droppedPathOfCodeRun([{ text, droppedPath }]) !== null
        ? mark
        : { type: mark.type };
    }),
  };
}
