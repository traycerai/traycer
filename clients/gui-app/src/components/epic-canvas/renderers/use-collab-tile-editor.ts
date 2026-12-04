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
import {
  absolutePositionToRelativePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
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
import {
  drainEditorInput,
  observeEditorChildChanges,
  observeEditorDrainsChanged,
  prepareEditorChildHandoffs,
} from "@/editor-core/editor-input-drain";
import { setArtifactEditorEditable } from "@/editor-core/editor-editability";
import { notifyEditorHandoff } from "@/editor-core/editor-handoff-events";
import { carrySelection } from "@/editor-core/carry-selection";
import { readEditorSelection } from "@/editor-core/read-editor-selection";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";
import {
  artifactCaretAwarenessKey,
  transferArtifactEditorPresence,
} from "@/editor-core/extensions/build-artifact-extensions";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
import {
  artifactImagesSettled,
  subscribeArtifactImageSettlement,
} from "@/hooks/artifacts/artifact-image-settlement-barrier";
import type { EditorFocusHandover } from "./editor-focus-handover";

const installingEditors = new WeakSet<Editor>();

export interface PreparedEditorInstall {
  readonly install: () => void;
  readonly fallback: (error: unknown) => void;
  readonly dispose: () => void;
}

export interface EditorHandoff {
  readonly ownsBinding: (binding: CollaborationBinding) => boolean;
  readonly drain: () => boolean;
  readonly onInputSettled: (listener: () => void) => () => void;
  readonly prepareInstall: (
    binding: CollaborationBinding,
  ) => PreparedEditorInstall | null;
}

function publishFocusedCursor(
  editor: Editor,
  binding: CollaborationBinding,
): void {
  const sync = editorYjsBinding(editor);
  if (!editor.view.hasFocus() || sync === null || sync.doc !== binding.doc)
    return;
  const anchor: unknown = absolutePositionToRelativePosition(
    editor.state.selection.anchor,
    sync.type,
    sync.mapping,
  );
  const head: unknown = absolutePositionToRelativePosition(
    editor.state.selection.head,
    sync.type,
    sync.mapping,
  );
  binding.awareness.setLocalStateField("cursor", { anchor, head });
}

function readScrollAnchor(
  editor: Editor,
  scroller: HTMLElement | null,
  prepared: PreparedCollaborationState,
) {
  if (scroller === null || scroller.clientHeight <= 0) return null;
  const rect = scroller.getBoundingClientRect();
  const contentRect = editor.view.dom.getBoundingClientRect();
  const point = editor.view.posAtCoords({
    left: Math.max(rect.left, contentRect.left) + 1,
    top: Math.max(rect.top, contentRect.top) + 1,
  });
  if (point === null) return null;
  const oldPosition = TextSelection.near(editor.state.doc.resolve(point.pos));
  return {
    position: carrySelection(oldPosition, editor.state.doc, prepared.state.doc)
      .head,
    top: editor.view.coordsAtPos(point.pos).top,
  };
}

function rebuildEditor(
  editor: Editor,
  prepared: PreparedCollaborationState | null,
  recreate: () => void,
  reportFault: boolean,
): void {
  try {
    if (reportFault)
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
        prepared?.dispose();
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
          name: "artifactHandoffGuard",
          addProseMirrorPlugins() {
            const guardedEditor = this.editor;
            return [
              new Plugin({
                filterTransaction(transaction) {
                  if (
                    installingEditors.has(guardedEditor) &&
                    transaction.docChanged
                  )
                    throw new Error(
                      "Document transaction during editor handoff",
                    );
                  return true;
                },
              }),
            ];
          },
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
    if (editor === null || editor.isDestroyed) return;
    const nextEditable = editable && !latest.isWriteSealed();
    if (editor.isEditable === nextEditable) return;
    const selection = editor.view.hasFocus()
      ? readEditorSelection(editor.view)
      : null;
    setArtifactEditorEditable(editor, nextEditable);
    if (selection !== null && !selection.eq(editor.state.selection)) {
      editor.view.dispatch(editor.state.tr.setSelection(selection));
    }
  }, [editor, editable, latest]);

  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed) return undefined;
    const root = editor.view.dom;
    let ended = false;
    let finalInput = false;
    let transactions = 0;
    let finalInputBasis = 0;
    let childInput = false;
    let childChanges = 0;
    let childBasis = 0;
    let domMutated = false;
    let settlementQueued = false;
    let wakeQueued = false;
    const wake = () => {
      if (wakeQueued) return;
      wakeQueued = true;
      queueMicrotask(() => {
        wakeQueued = false;
        if (editor.isDestroyed) return;
        for (const listener of inputSettledListeners.current) listener();
      });
    };
    const observer = new MutationObserver(() => {
      if (composing.current) domMutated = true;
    });
    observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    const complete = () => {
      composing.current = false;
      wake();
    };
    const settle = () => {
      if (
        settlementQueued ||
        !composing.current ||
        !ended ||
        !finalInput ||
        (transactions <= finalInputBasis &&
          (!childInput || childChanges <= childBasis))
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
          (transactions <= finalInputBasis &&
            (!childInput || childChanges <= childBasis))
        )
          return;
        complete();
      });
    };
    const start = (event: CompositionEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".cm-editor") !== null
      )
        return;
      composing.current = true;
      ended = false;
      finalInput = false;
      transactions = 0;
      finalInputBasis = 0;
      childInput = false;
      childChanges = 0;
      childBasis = 0;
      domMutated = false;
      observer.takeRecords();
    };
    const end = (event: CompositionEvent) => {
      wake();
      if (
        event.target instanceof Element &&
        event.target.closest(".cm-editor") !== null
      )
        return;
      ended = true;
      settle();
      if (event.data === "")
        queueMicrotask(() => {
          if (observer.takeRecords().length > 0) domMutated = true;
          if (
            composing.current &&
            ended &&
            !finalInput &&
            !domMutated &&
            transactions === 0 &&
            childChanges === 0 &&
            !editor.isDestroyed &&
            !editor.view.composing
          )
            complete();
        });
    };
    const beforeInput = (event: Event) => {
      if (event instanceof InputEvent && composing.current) {
        finalInputBasis = transactions;
        childBasis = childChanges;
        finalInput = false;
      }
    };
    const input = (event: Event) => {
      if (!(event instanceof InputEvent) || !composing.current) return;
      wake();
      // Interim IME input does not establish that the final DOM write landed.
      if (event.isComposing) return;
      finalInput = true;
      childInput =
        event.target instanceof Element &&
        event.target.closest(".cm-editor") !== null;
      queueMicrotask(settle);
    };
    const beforeTransaction = ({
      transaction: tr,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (
        composing.current &&
        tr.getMeta(ySyncPluginKey) !== undefined &&
        observer.takeRecords().length > 0
      ) {
        domMutated = true;
      }
    };
    const transaction = ({
      transaction: tr,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      wake();
      if (composing.current && tr.getMeta(ySyncPluginKey) !== undefined) {
        // The view's synchronous render of a remote transaction is not IME input.
        observer.takeRecords();
        return;
      }
      if (
        composing.current &&
        tr.docChanged &&
        tr.getMeta(ySyncPluginKey) === undefined
      ) {
        transactions += 1;
        settle();
      }
    };
    root.addEventListener("compositionstart", start);
    root.addEventListener("compositionend", end);
    root.addEventListener("beforeinput", beforeInput);
    root.addEventListener("input", input);
    editor.on("beforeTransaction", beforeTransaction);
    editor.on("transaction", transaction);
    const stopChildChanges = observeEditorChildChanges(editor, () => {
      wake();
      if (composing.current) {
        childChanges += 1;
        settle();
      }
    });
    return () => {
      root.removeEventListener("compositionstart", start);
      root.removeEventListener("compositionend", end);
      root.removeEventListener("beforeinput", beforeInput);
      root.removeEventListener("input", input);
      editor.off("beforeTransaction", beforeTransaction);
      editor.off("transaction", transaction);
      stopChildChanges();
      observer.disconnect();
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
      let childInstalls: Array<() => void> | null;
      try {
        childInstalls = prepareEditorChildHandoffs(editor, prepared.state.doc);
      } catch {
        prepared.dispose();
        return null;
      }
      if (childInstalls === null) {
        prepared.dispose();
        return null;
      }
      const outgoing = editorYjsBinding(editor)?.doc;
      const outgoingBinding = editorYjsBinding(editor);
      const previous = editor.state.doc;
      const scroller = scrollContainerRef?.current ?? null;
      const scrollTop = scroller?.scrollTop ?? 0;
      let anchor: { readonly position: number; readonly top: number } | null =
        null;
      try {
        anchor = readScrollAnchor(editor, scroller, prepared);
      } catch {
        prepared.dispose();
        return null;
      }
      let status: "prepared" | "installed" | "disposed" | "failed" = "prepared";
      const validate = () => status === "prepared" && !editor.isDestroyed;
      return {
        install: () => {
          if (!validate()) throw new Error("Stale editor handoff");
          status = "installed";
          focusHandover?.capture(editor);
          installingEditors.add(editor);
          try {
            // Stop outgoing Yjs observers before ProseMirror retires cursor views.
            outgoingBinding?.destroy();
            editor.view.updateState(prepared.state);
            for (const installChild of childInstalls) installChild();
            transferArtifactEditorPresence(editor, binding.awareness, user);
            publishFocusedCursor(editor, binding);
            if (scroller !== null) {
              scroller.scrollTop =
                anchor === null
                  ? scrollTop
                  : scrollTop +
                    editor.view.coordsAtPos(anchor.position).top -
                    anchor.top;
            }
            notifyEditorHandoff(
              editor,
              outgoing === undefined
                ? undefined
                : { previous, outgoing, successor: binding.doc },
            );
          } finally {
            installingEditors.delete(editor);
          }
        },
        dispose: () => {
          if (status !== "prepared") return;
          status = "disposed";
          prepared.dispose();
        },
        fallback: (error) => {
          if (status === "disposed" || status === "failed") return;
          status = "failed";
          setFallbackBinding(binding);
          void error;
          rebuildEditor(
            editor,
            prepared,
            () => setGeneration((value) => value + 1),
            true,
          );
        },
      };
    },
    [editor, focusHandover, scrollContainerRef, user],
  );

  const drain = useCallback(
    () =>
      editor !== null &&
      !composing.current &&
      artifactImagesSettled(editor) &&
      drainEditorInput(editor),
    [editor],
  );
  const ownsBinding = useCallback(
    (binding: CollaborationBinding) => {
      if (editor === null || editor.isDestroyed) return false;
      const current = editorYjsBinding(editor);
      return (
        current?.doc === binding.doc &&
        current.type === binding.fragment &&
        artifactCaretAwarenessKey.getState(editor.state) === binding.awareness
      );
    },
    [editor],
  );
  const onInputSettled = useCallback(
    (listener: () => void) => {
      inputSettledListeners.current.add(listener);
      if (editor === null)
        return () => {
          inputSettledListeners.current.delete(listener);
        };
      const stopDrains = observeEditorDrainsChanged(editor, listener);
      const stopImages = subscribeArtifactImageSettlement(editor, listener);
      return () => {
        inputSettledListeners.current.delete(listener);
        stopDrains();
        stopImages();
      };
    },
    [editor],
  );
  useLayoutEffect(() => {
    if (editor === null || registerHandoff === undefined) return undefined;
    return registerHandoff({
      ownsBinding,
      drain,
      onInputSettled,
      prepareInstall,
    });
  }, [
    drain,
    editor,
    onInputSettled,
    ownsBinding,
    prepareInstall,
    registerHandoff,
  ]);
  const previousBodyProps = useRef({ doc, fragment, awareness });
  useLayoutEffect(() => {
    const previous = previousBodyProps.current;
    previousBodyProps.current = { doc, fragment, awareness };
    if (
      previous.doc === doc &&
      previous.fragment === fragment &&
      previous.awareness === awareness
    )
      return;
    if (editor === null || editor.isDestroyed) return;
    if (ownsBinding({ doc, fragment, awareness })) return;
    focusHandover?.capture(editor);
    rebuildEditor(
      editor,
      null,
      () => {
        setFallbackBinding({ doc, fragment, awareness });
        setGeneration((value) => value + 1);
      },
      false,
    );
  }, [editor, doc, fragment, awareness, focusHandover, ownsBinding]);
  return editor;
}
