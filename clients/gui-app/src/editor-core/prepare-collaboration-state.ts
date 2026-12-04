import type { Editor } from "@tiptap/core";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, Plugin, TextSelection } from "@tiptap/pm/state";
import { columnResizingPluginKey, ResizeState } from "@tiptap/pm/tables";
import {
  defaultDeleteFilter,
  defaultProtectedNodes,
  yCursorPlugin,
  yCursorPluginKey,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
  yUndoPluginKey,
} from "@tiptap/y-tiptap";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { carrySelection } from "./carry-selection";
import { carryDraftQuote } from "@/lib/comments/draft-body-projection";
import {
  commentDecorationsPluginKey,
  setCommentDecorationSnapshot,
} from "./extensions/comment-decorations-extension";
import { readArtifactDocument } from "./read-artifact-document";
import { readEditorSelection } from "./read-editor-selection";
import type { CollabUser } from "./awareness/derive-collab-user";
import {
  artifactCaretAwarenessKey,
  createArtifactCaretAwarenessPlugin,
  guardArtifactSyncView,
} from "./extensions/build-artifact-extensions";
import {
  getArtifactFindState,
  setArtifactFindSearchMeta,
} from "./extensions/artifact-find-extension";

export interface CollaborationBinding {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: Awareness;
}

export interface PreparedCollaborationState {
  readonly state: EditorState;
  readonly dispose: () => void;
}

function retainedResizePlugin(oldResize: Plugin | undefined): Plugin | null {
  const state = oldResize?.spec.state;
  if (oldResize === undefined || state === undefined) return null;
  return new Plugin({
    ...oldResize.spec,
    state: { ...state, init: () => new ResizeState(-1, false) },
  });
}

function fillEmptyProjection(projection: ProseMirrorNode): ProseMirrorNode {
  return projection.childCount === 0
    ? (projection.type.createAndFill() ?? projection)
    : projection;
}

function carryCommentPresentation(
  previous: EditorState,
  prepared: EditorState,
): EditorState {
  const doc = prepared.doc;
  const oldComment = commentDecorationsPluginKey.getState(previous);
  if (
    oldComment !== undefined &&
    (oldComment.snapshot.draftRange !== null ||
      oldComment.snapshot.activeThreadId !== null ||
      oldComment.snapshot.hoverThreadId !== null ||
      oldComment.snapshot.flashThreadId !== null ||
      oldComment.snapshot.resolvedThreadIds.size > 0 ||
      oldComment.snapshot.liveThreadIds !== null)
  ) {
    const oldRange = oldComment.snapshot.draftRange;
    const quotedText =
      oldRange === null
        ? ""
        : previous.doc.textBetween(oldRange.from, oldRange.to, " ");
    const draftRange =
      oldRange === null
        ? null
        : carryDraftQuote(previous.doc, doc, { ...oldRange, quotedText });
    return prepared.apply(
      setCommentDecorationSnapshot(prepared.tr, {
        ...oldComment.snapshot,
        draftRange,
      }),
    );
  }
  return prepared;
}

/** Prepare the successor from its own Yjs history, without writing either doc. */
export function prepareCollaborationState(
  editor: Editor,
  binding: CollaborationBinding,
  user: CollabUser,
): PreparedCollaborationState | null {
  if (editor.isDestroyed || binding.fragment.doc !== binding.doc) return null;
  const previous = editor.state;
  const oldSync = ySyncPluginKey.get(previous);
  const oldUndo = yUndoPluginKey.get(previous);
  const oldCursor = yCursorPluginKey.get(previous);
  const oldAwareness = artifactCaretAwarenessKey.get(previous);
  const oldResize = columnResizingPluginKey.get(previous);
  if (
    oldSync === undefined ||
    oldUndo === undefined ||
    oldCursor === undefined ||
    oldAwareness === undefined
  )
    return null;
  const mapping = new Map<Y.XmlElement, ProseMirrorNode>();
  const projection = readArtifactDocument(binding.fragment, editor.schema, {
    omitElements: new Set(),
    trackNode: (element, node) => {
      mapping.set(element, node);
    },
  });
  const doc = fillEmptyProjection(projection);
  doc.check();
  const syncResult: unknown = ySyncPlugin(binding.fragment, {
    mapping,
  });
  if (!(syncResult instanceof Plugin)) return null;
  const sync = guardArtifactSyncView(syncResult);
  const destroyListeners = binding.doc._observers.get("destroy");
  const before = new Set<unknown>(destroyListeners);
  const manager = new Y.UndoManager(binding.fragment, {
    trackedOrigins: new Set([ySyncPluginKey]),
    deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
    captureTransaction: (transaction) =>
      transaction.meta.get("addToHistory") !== false,
  });
  const addedListeners = Array.from(
    binding.doc._observers.get("destroy") ?? [],
  ).filter((listener: unknown) => !before.has(listener));
  let disposed = false;
  let editorDestroying = false;
  const onEditorDestroy = () => {
    editorDestroying = true;
  };
  editor.on("destroy", onEditorDestroy);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    editor.off("destroy", onEditorDestroy);
    manager.destroy();
    const listeners = binding.doc._observers.get("destroy");
    for (const listener of addedListeners) listeners?.delete(listener);
  };
  try {
    const undo: Plugin = yUndoPlugin({ undoManager: manager });
    const undoView = undo.spec.view;
    let restore: (() => void) | null = null;
    undo.spec.view = (view) => {
      restore?.();
      restore = null;
      const inner = undoView?.(view);
      return {
        destroy: () => {
          const reopen =
            !editorDestroying && yUndoPluginKey.get(view.state) === undo;
          const observers = manager._observers;
          const trackedSelf = manager.trackedOrigins.has(manager);
          inner?.destroy?.();
          if (reopen) {
            restore = () => {
              if (trackedSelf) manager.trackedOrigins.add(manager);
              manager.doc.on(
                "afterTransaction",
                manager.afterTransactionHandler,
              );
              manager._observers = observers;
            };
          } else {
            dispose();
          }
        },
      };
    };
    const cursorResult: unknown = yCursorPlugin(binding.awareness, {
      cursorBuilder: (value: Record<string, unknown>) =>
        CollaborationCaret.options.render(value),
      selectionBuilder: (value: Record<string, unknown>) =>
        CollaborationCaret.options.selectionRender(value),
    });
    if (!(cursorResult instanceof Plugin)) {
      dispose();
      return null;
    }
    const cursor = cursorResult;
    const awareness = createArtifactCaretAwarenessPlugin(
      binding.awareness,
      user,
      editor.storage.collaborationCaret,
    );
    const resize = retainedResizePlugin(oldResize);
    const plugins = previous.plugins.map((plugin) => {
      if (plugin === oldSync) return sync;
      if (plugin === oldUndo) return undo;
      if (plugin === oldCursor) return cursor;
      if (plugin === oldAwareness) return awareness;
      if (plugin === oldResize && resize !== null) return resize;
      return plugin;
    });
    let prepared = EditorState.create({
      schema: editor.schema,
      doc,
      selection: carrySelection(
        editor.view.hasFocus()
          ? readEditorSelection(editor.view)
          : previous.selection,
        previous.doc,
        doc,
      ),
      storedMarks: previous.storedMarks,
      plugins,
    });
    prepared = carryCommentPresentation(previous, prepared);
    const find = getArtifactFindState(editor);
    if (find.query !== "") {
      const current =
        find.currentIndex < 0 ? undefined : find.matches.at(find.currentIndex);
      const preferredPosition =
        current === undefined
          ? null
          : carrySelection(
              TextSelection.create(previous.doc, current.from),
              previous.doc,
              doc,
            ).from;
      prepared = prepared.apply(
        setArtifactFindSearchMeta(
          prepared.tr,
          {
            requestId: find.requestId,
            query: find.query,
            matchCase: find.matchCase,
          },
          preferredPosition,
        ),
      );
    }
    return { state: prepared, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
