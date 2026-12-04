import type { Editor } from "@tiptap/core";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { EditorState, Plugin, TextSelection } from "@tiptap/pm/state";
import {
  initProseMirrorDoc,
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
import type { CollabUser } from "./awareness/derive-collab-user";
import {
  artifactCaretAwarenessKey,
  createArtifactCaretAwarenessPlugin,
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
  if (
    oldSync === undefined ||
    oldUndo === undefined ||
    oldCursor === undefined ||
    oldAwareness === undefined
  )
    return null;
  const projection = initProseMirrorDoc(binding.fragment, editor.schema);
  const syncResult: unknown = ySyncPlugin(binding.fragment, {
    mapping: projection.mapping,
  });
  if (!(syncResult instanceof Plugin)) return null;
  const sync = syncResult;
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
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    manager.destroy();
    const listeners = binding.doc._observers.get("destroy");
    for (const listener of addedListeners) listeners?.delete(listener);
  };
  try {
    const undo: Plugin = yUndoPlugin({ undoManager: manager });
    const undoView = undo.spec.view;
    undo.spec.view = (view) => {
      const inner = undoView?.(view);
      return {
        destroy: () => {
          inner?.destroy?.();
          dispose();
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
    const plugins = previous.plugins.map((plugin) => {
      if (plugin === oldSync) return sync;
      if (plugin === oldUndo) return undo;
      if (plugin === oldCursor) return cursor;
      if (plugin === oldAwareness) return awareness;
      return plugin;
    });
    let prepared = EditorState.create({
      schema: editor.schema,
      doc: projection.doc,
      selection: carrySelection(
        previous.selection,
        previous.doc,
        projection.doc,
      ),
      storedMarks: previous.storedMarks,
      plugins,
    });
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
              projection.doc,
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
