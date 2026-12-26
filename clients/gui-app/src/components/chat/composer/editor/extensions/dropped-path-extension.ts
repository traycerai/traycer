import { Extension, type Editor } from "@tiptap/core";
import { Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Transform, type Mapping } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  DROPPED_PATH_ATTR,
  droppedPathOfCodeRun,
  droppedPathSchema,
  type DroppedPath,
} from "@traycer/protocol/common/dropped-path";
import { isJsonContent } from "@/lib/editor/prosemirror-json";

const DROPPED_PATH_HTML_ATTR = "data-dropped-path";
const COMPOSITION_META = "composition";

/**
 * The runs of code whose recorded file no longer holds, still in the document
 * because a word is being composed. Set as a transaction's meta, it has them
 * cleared.
 */
const staleRunsKey = new PluginKey<ReadonlyArray<CodeRun>>("droppedPath");

/**
 * Lets the composer's inline code keep which file a dropped path names
 * (`droppedPath`), for the agent's text alone: nothing drawn changes. Copying
 * the whole path carries it to where it is pasted, as a mention's attributes
 * are.
 *
 * It goes for good as soon as the code no longer reads exactly as the drop
 * inserted it: an edited, partly copied or joined path is another path. Only
 * undoing that edit brings it back.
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
    const { editor } = this;
    return [
      new Plugin<ReadonlyArray<CodeRun>>({
        key: staleRunsKey,
        state: {
          init: (_config, state) => staleRuns(state.doc, []),
          apply: (tr, stale) =>
            tr.docChanged
              ? staleRuns(tr.doc, mappedRanges(stale, tr.mapping))
              : stale,
        },
        // Redrawing the code would break an input method mid-word, so nothing
        // is cleared until the composition ends, whatever changes the document
        // meanwhile. Until then the saved document and the clipboard leave the
        // file out on their own.
        appendTransaction: (transactions, _oldState, newState) => {
          if (editor.view.composing) return null;
          const stale = staleRunsKey.getState(newState) ?? [];
          const settled = transactions.some(
            (transaction) =>
              transaction.getMeta(staleRunsKey) !== undefined ||
              (transaction.docChanged &&
                transaction.getMeta(COMPOSITION_META) === undefined),
          );
          return settled && stale.length > 0
            ? withoutDroppedPaths(newState.tr, stale)
            : null;
        },
        props: {
          transformCopied: copiedSlice,
          handleDOMEvents: {
            compositionend: (view) => {
              clearStaleRunsAfterComposition(view);
              return false;
            },
          },
        },
      }),
    ];
  },
});

/** On the next task: some keyboards deliver the word after `compositionend`. */
function clearStaleRunsAfterComposition(view: EditorView): void {
  window.setTimeout(() => {
    if (view.isDestroyed || view.composing) return;
    const stale = staleRunsKey.getState(view.state) ?? [];
    if (stale.length === 0) return;
    view.dispatch(view.state.tr.setMeta(staleRunsKey, stale));
  }, 0);
}

function droppedPathFromHtml(value: string | null): DroppedPath | null {
  if (value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return droppedPathSchema.safeParse(parsed).data ?? null;
  } catch {
    return null;
  }
}

interface Range {
  readonly from: number;
  readonly to: number;
}

interface CodeRun extends Range {
  readonly pieces: ReadonlyArray<{
    readonly text: string;
    readonly droppedPath: unknown;
  }>;
}

/** Every run of inline code in `doc`: code text nodes in a row. */
function codeRuns(doc: ProseMirrorNode): CodeRun[] {
  const { code } = doc.type.schema.marks;
  const runs: CodeRun[] = [];
  doc.descendants((block, blockPos) => {
    if (!block.isTextblock) return true;
    block.forEach((child, offset) => {
      const mark = code.isInSet(child.marks);
      if (mark === undefined || child.text === undefined) return;
      const from = blockPos + 1 + offset;
      const to = from + child.nodeSize;
      const droppedPath: unknown = mark.attrs[DROPPED_PATH_ATTR];
      const piece = { text: child.text, droppedPath };
      const previous = runs.at(-1);
      if (previous?.to !== from) {
        runs.push({ from, to, pieces: [piece] });
        return;
      }
      runs[runs.length - 1] = {
        from: previous.from,
        to,
        pieces: [...previous.pieces, piece],
      };
    });
    return false;
  });
  return runs;
}

function recordsDroppedPath(run: CodeRun): boolean {
  return run.pieces.some((piece) => piece.droppedPath !== null);
}

/**
 * The runs of `doc` that record a dropped file and do not name it: their text
 * is not what the drop inserted, or was not at some point (`edited`).
 */
function staleRuns(
  doc: ProseMirrorNode,
  edited: ReadonlyArray<Range>,
): CodeRun[] {
  return codeRuns(doc).filter(
    (run) =>
      recordsDroppedPath(run) &&
      (droppedPathOfCodeRun(run.pieces) === null ||
        edited.some(({ from, to }) => from < run.to && run.from < to)),
  );
}

function mappedRanges(ranges: ReadonlyArray<Range>, mapping: Mapping): Range[] {
  return ranges.map(({ from, to }) => ({
    from: mapping.map(from, 1),
    to: mapping.map(to, -1),
  }));
}

/** Makes `runs` the same code with no file recorded. */
function withoutDroppedPaths<T extends Transform>(
  transform: T,
  runs: ReadonlyArray<CodeRun>,
): T {
  const { code } = transform.doc.type.schema.marks;
  runs.forEach(({ from, to }) => transform.addMark(from, to, code.create()));
  return transform;
}

/**
 * What a copy, a cut or a drag takes out of the editor. Its HTML is there for
 * any app to read, so only a whole path that still names its file keeps it,
 * and none does while a word is composed or an edited path waits to be cleared.
 */
function copiedSlice(slice: Slice, view: EditorView): Slice {
  const { state } = view;
  const waiting = staleRunsKey.getState(state) ?? [];
  const copied = new Transform(
    state.schema.topNodeType.create(null, slice.content),
  );
  const stale =
    view.composing || waiting.length > 0
      ? codeRuns(copied.doc).filter(recordsDroppedPath)
      : staleRuns(copied.doc, []);
  if (stale.length === 0) return slice;
  const { content } = withoutDroppedPaths(copied, stale).doc;
  return new Slice(content, slice.openStart, slice.openEnd);
}

/**
 * The composer's document, where only code that still reads as the drop
 * inserted it names a file. The editor writes every attribute of a mark, so
 * all other code would carry an empty one: it is saved as the bare mark.
 */
export function composerDocumentJson(editor: Editor): JsonContent {
  const { state } = editor;
  const stale = staleRunsKey.getState(state) ?? [];
  const cleared: unknown =
    stale.length === 0
      ? null
      : withoutDroppedPaths(state.tr, stale).doc.toJSON();
  return withBareCode(isJsonContent(cleared, 0) ? cleared : editor.getJSON());
}

export function withBareCode(node: JsonContent): JsonContent {
  const { content, marks } = node;
  if (content !== undefined) {
    return { ...node, content: content.map(withBareCode) };
  }
  if (marks === undefined) return node;
  return {
    ...node,
    marks: marks.map((mark) =>
      mark.type === "code" && mark.attrs?.[DROPPED_PATH_ATTR] === null
        ? { type: mark.type }
        : mark,
    ),
  };
}
