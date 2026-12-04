import { useEditor, type Editor } from "@tiptap/react";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Extension } from "@tiptap/core";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import * as Y from "yjs";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { Awareness } from "y-protocols/awareness";
import {
  buildArtifactExtensions,
  ARTIFACT_EDITOR_CONTENT_CLASS,
  type CollabUser,
} from "@/editor-core";
import { AnchorReporter } from "@/editor-core/extensions/anchor-reporter-extension";
import { openArtifactAnchorReporter } from "@/stores/comments/anchor-positions-store";
import {
  prepareCollaborationState,
  type CollaborationBinding,
  type PreparedCollaborationState,
} from "@/editor-core/prepare-collaboration-state";
import { drainEditorInput } from "@/editor-core/editor-input-drain";
import { carrySelection } from "@/editor-core/carry-selection";
import { transferArtifactEditorPresence } from "@/editor-core/extensions/build-artifact-extensions";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
import type { EditorFocusHandover } from "./editor-focus-handover";

export interface PreparedEditorInstall {
  readonly install: () => void;
  readonly fallback: (error: unknown) => void;
  readonly dispose: () => void;
}

export interface EditorHandoff {
  readonly drain: () => boolean;
  readonly onInputSettled: (listener: () => void) => () => void;
  readonly prepareInstall: (
    binding: CollaborationBinding,
  ) => PreparedEditorInstall | null;
}

function destroyFailedEditor(
  editor: Editor,
  prepared: PreparedCollaborationState,
  recreate: () => void,
): void {
  try {
    captureReportIssueError({
      error: new Error("Editor installation failed"),
      componentStack: null,
      errorCode: null,
      sourceAction: "Canvas tile",
    });
  } finally {
    try {
      editor.destroy();
    } finally {
      try {
        prepared.dispose();
      } finally {
        recreate();
      }
    }
  }
}

function createEditorCallbackBridge(initial: {
  readonly isWriteSealed: (() => boolean) | undefined;
  readonly onCommentShortcut: ((editor: Editor) => boolean) | null;
  readonly placeholderText: string;
  readonly titlePlaceholderText: string;
}) {
  let current = initial;
  return {
    update: (next: typeof initial) => {
      current = next;
    },
    isWriteSealed: () => current.isWriteSealed?.() === true,
    comment: (editor: Editor) => current.onCommentShortcut?.(editor) ?? false,
    placeholder: () => current.placeholderText,
    titlePlaceholder: () => current.titlePlaceholderText,
  };
}

interface UseCollabTileEditorParams {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: Awareness;
  readonly editable: boolean;
  readonly isWriteSealed?: () => boolean;
  /**
   * Caret identity for CollaborationCaret. Resolved by the consumer from
   * the auth store so two tabs on the same machine logged into different
   * users render distinct remote carets. Must be stable across re-renders
   * for a single (userId × epicId) - callers typically memoize.
   */
  readonly user: CollabUser;
  /**
   * Wired through to `CommentShortcutExtension` (`Cmd+Opt+M`). Pass `null`
   * for tiles whose artifact type doesn't support comments - the extension
   * still mounts but the keystroke is a no-op.
   */
  readonly onCommentShortcut: ((editor: Editor) => boolean) | null;
  /**
   * Identifier pair routed through the `AnchorReporter` extension so
   * `useAnchorPositionsStore` knows which (epicId, artifactId) bucket to
   * write the latest threadAnchor positions into. Pass `null` when the
   * artifact doesn't support comments - the reporter is then omitted.
   */
  readonly anchorScope: {
    readonly epicId: string;
    readonly artifactId: string;
  } | null;
  /**
   * Empty-document hint for the `Placeholder` extension. Derived from the
   * artifact kind by the consumer so a spec and a ticket can prompt
   * differently.
   */
  readonly placeholderText: string;
  /**
   * Hint shown inside an empty leading level-1 heading (the Notion-style
   * title line). Kind-agnostic.
   */
  readonly titlePlaceholderText: string;
  readonly focusHandover?: EditorFocusHandover;
  readonly scrollContainerRef?: RefObject<HTMLDivElement | null>;
  readonly registerHandoff?: (
    handoff: EditorHandoff,
  ) => (() => void) | undefined;
}

/**
 * Mounts a Tiptap `Editor` bound to a Y.XmlFragment via the shared artifact
 * extension bundle. The caller gates this hook until the fragment is present
 * so Tiptap never boots a placeholder editor and then swaps it under the same
 * React mount.
 */
export function useCollabTileEditor(
  params: UseCollabTileEditorParams,
): Editor | null {
  const {
    doc,
    fragment,
    awareness,
    editable,
    isWriteSealed,
    user,
    onCommentShortcut,
    anchorScope,
    placeholderText,
    titlePlaceholderText,
    focusHandover,
    scrollContainerRef,
    registerHandoff,
  } = params;
  const [latest] = useState(() =>
    createEditorCallbackBridge({
      isWriteSealed,
      onCommentShortcut,
      placeholderText,
      titlePlaceholderText,
    }),
  );
  useLayoutEffect(() => {
    latest.update({
      isWriteSealed,
      onCommentShortcut,
      placeholderText,
      titlePlaceholderText,
    });
  }, [
    isWriteSealed,
    latest,
    onCommentShortcut,
    placeholderText,
    titlePlaceholderText,
  ]);
  const [generation, setGeneration] = useState(0);
  const [fallbackBinding, setFallbackBinding] =
    useState<CollaborationBinding | null>(null);
  const composing = useRef(false);
  const inputSettledListeners = useRef(new Set<() => void>());
  if (fallbackBinding !== null && fallbackBinding.doc === doc)
    setFallbackBinding(null);
  const initialBinding = fallbackBinding ?? { doc, fragment, awareness };

  const editor = useEditor(
    {
      extensions: [
        ...buildArtifactExtensions({
          doc: initialBinding.doc,
          fragment: initialBinding.fragment,
          awareness: initialBinding.awareness,
          user,
          onCommentShortcut: latest.comment,
          placeholderText: latest.placeholder,
          titlePlaceholderText: latest.titlePlaceholder,
        }),
        Extension.create({
          name: "artifactBodyWriteSeal",
          addProseMirrorPlugins() {
            return [
              new Plugin({
                filterTransaction(transaction) {
                  if (!transaction.docChanged || !latest.isWriteSealed())
                    return true;
                  const sync: unknown = transaction.getMeta(ySyncPluginKey);
                  return (
                    typeof sync === "object" &&
                    sync !== null &&
                    "isChangeOrigin" in sync &&
                    sync.isChangeOrigin === true
                  );
                },
              }),
            ];
          },
        }),
        ...(anchorScope === null
          ? []
          : [
              AnchorReporter.configure({
                epicId: anchorScope.epicId,
                artifactId: anchorScope.artifactId,
                openReporter: openArtifactAnchorReporter,
              }),
            ]),
      ],
      editable,
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          class: ARTIFACT_EDITOR_CONTENT_CLASS,
          "data-artifact-editor": "",
        },
      },
    },
    // `user.name` / `user.color` intentionally not in deps - caret identity
    // is advertised through awareness without a full editor rebuild.
    // The shortcut and seal callbacks read their current values from refs.
    [generation, anchorScope?.epicId, anchorScope?.artifactId],
  );

  useLayoutEffect(() => {
    if (editor !== null && !editor.isDestroyed)
      editor.setEditable(editable && !latest.isWriteSealed(), false);
  }, [editor, editable, latest]);

  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed) return undefined;
    const root = editor.view.dom;
    let ended = false;
    let finalInput = false;
    let transactions = 0;
    let finalInputBasis = 0;
    let childInput = false;
    let settlementQueued = false;
    const settle = () => {
      if (
        settlementQueued ||
        !composing.current ||
        !ended ||
        !finalInput ||
        (transactions <= finalInputBasis && !childInput)
      )
        return;
      settlementQueued = true;
      queueMicrotask(() => {
        settlementQueued = false;
        if (
          !composing.current ||
          !ended ||
          !finalInput ||
          editor.isDestroyed ||
          editor.view.composing ||
          (transactions <= finalInputBasis && !childInput)
        )
          return;
        composing.current = false;
        if (!drainEditorInput(editor)) return;
        for (const listener of inputSettledListeners.current) listener();
      });
    };
    const start = () => {
      composing.current = true;
      ended = false;
      finalInput = false;
      transactions = 0;
      finalInputBasis = 0;
      childInput = false;
    };
    const end = () => {
      ended = true;
      settle();
    };
    const beforeInput = (event: Event) => {
      if (event instanceof InputEvent && composing.current) {
        finalInputBasis = transactions;
        finalInput = false;
      }
    };
    const input = (event: Event) => {
      if (!(event instanceof InputEvent) || !composing.current) return;
      finalInput = true;
      childInput =
        event.target instanceof Element &&
        event.target.closest(".cm-editor") !== null;
      queueMicrotask(settle);
    };
    const transaction = ({
      transaction: tr,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (composing.current && tr.docChanged) {
        transactions += 1;
        settle();
      }
    };
    root.addEventListener("compositionstart", start);
    root.addEventListener("compositionend", end);
    root.addEventListener("beforeinput", beforeInput);
    root.addEventListener("input", input);
    editor.on("transaction", transaction);
    return () => {
      root.removeEventListener("compositionstart", start);
      root.removeEventListener("compositionend", end);
      root.removeEventListener("beforeinput", beforeInput);
      root.removeEventListener("input", input);
      editor.off("transaction", transaction);
      composing.current = false;
    };
  }, [editor]);

  const prepareInstall = useCallback(
    (binding: CollaborationBinding): PreparedEditorInstall | null => {
      if (
        editor === null ||
        editor.isDestroyed ||
        editor.view.composing ||
        composing.current
      )
        return null;
      let prepared: PreparedCollaborationState | null;
      try {
        prepared = prepareCollaborationState(editor, binding, user);
      } catch {
        return null;
      }
      if (prepared === null) return null;
      const scroller = scrollContainerRef?.current ?? null;
      const scrollTop = scroller?.scrollTop ?? 0;
      let anchor: { readonly position: number; readonly top: number } | null =
        null;
      try {
        if (scroller !== null && scroller.clientHeight > 0) {
          const rect = scroller.getBoundingClientRect();
          const contentRect = editor.view.dom.getBoundingClientRect();
          const point = editor.view.posAtCoords({
            left: Math.max(rect.left, contentRect.left) + 1,
            top: Math.max(rect.top, contentRect.top) + 1,
          });
          if (point !== null) {
            const oldPosition = TextSelection.near(
              editor.state.doc.resolve(point.pos),
            );
            anchor = {
              position: carrySelection(
                oldPosition,
                editor.state.doc,
                prepared.state.doc,
              ).head,
              top: editor.view.coordsAtPos(point.pos).top,
            };
          }
        }
      } catch {
        prepared.dispose();
        return null;
      }
      return {
        install: () => {
          focusHandover?.capture(editor);
          editor.view.updateState(prepared.state);
          transferArtifactEditorPresence(editor, binding.awareness, user);
          if (scroller !== null) {
            scroller.scrollTop =
              anchor === null
                ? scrollTop
                : scrollTop +
                  editor.view.coordsAtPos(anchor.position).top -
                  anchor.top;
          }
        },
        dispose: prepared.dispose,
        fallback: (error) => {
          setFallbackBinding(binding);
          void error;
          destroyFailedEditor(editor, prepared, () =>
            setGeneration((value) => value + 1),
          );
        },
      };
    },
    [editor, focusHandover, scrollContainerRef, user],
  );

  const drain = useCallback(
    () => editor !== null && !composing.current && drainEditorInput(editor),
    [editor],
  );
  const onInputSettled = useCallback((listener: () => void) => {
    inputSettledListeners.current.add(listener);
    return () => {
      inputSettledListeners.current.delete(listener);
    };
  }, []);
  useLayoutEffect(() => {
    if (editor === null || registerHandoff === undefined) return undefined;
    return registerHandoff({ drain, onInputSettled, prepareInstall });
  }, [drain, editor, onInputSettled, prepareInstall, registerHandoff]);
  return editor;
}
