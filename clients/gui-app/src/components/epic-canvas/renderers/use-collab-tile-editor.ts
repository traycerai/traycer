import { useEditor, type Editor } from "@tiptap/react";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Extension } from "@tiptap/core";
import { Plugin, type Transaction } from "@tiptap/pm/state";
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
  prepareGuardedCollaborationTransaction,
  type CollaborationBinding,
  type PreparedCollaborationTransaction,
} from "@/editor-core/prepare-collaboration-transaction";
import {
  artifactCollaborationRebindKey,
  detachCollaborationViews,
} from "@/editor-core/artifact-collaboration-rebind";
import { captureCollaborationAnchors } from "@/editor-core/translate-collaboration-anchor";
import {
  drainEditorInput,
  observeEditorChildChanges,
  observeEditorDrainsChanged,
} from "@/editor-core/editor-input-drain";
import { setArtifactEditorEditable } from "@/editor-core/editor-editability";
import { flushEditorDOM } from "@/editor-core/flush-editor-dom";
import { holdEditorPresence } from "@/editor-core/awareness/editor-presence";
import { readEditorSelection } from "@/editor-core/read-editor-selection";
import { readArtifactDocument } from "@/editor-core/read-artifact-document";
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

const ArtifactHandoffGuard = Extension.create({
  name: "artifactHandoffGuard",
  addProseMirrorPlugins() {
    const guardedEditor = this.editor;
    return [
      new Plugin({
        filterTransaction(transaction, state) {
          if (
            installingEditors.has(guardedEditor) &&
            transaction.docChanged &&
            transaction.getMeta(artifactCollaborationRebindKey) === undefined
          ) {
            // An appended transaction applies to the not-yet-installed state;
            // a separate reentrant dispatch applies to the current view state.
            if (state !== guardedEditor.view.state) return true;
            throw new Error("Document transaction during editor handoff");
          }
          return true;
        },
      }),
    ];
  },
});

function withHandoffGuard(editor: Editor, install: () => void): void {
  installingEditors.add(editor);
  try {
    install();
  } finally {
    installingEditors.delete(editor);
  }
}

function withCleanup(action: () => void, cleanup: () => void): void {
  try {
    action();
  } finally {
    cleanup();
  }
}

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
  prepared: PreparedCollaborationTransaction,
) {
  if (scroller === null || scroller.clientHeight <= 0) return null;
  const rect = scroller.getBoundingClientRect();
  const contentRect = editor.view.dom.getBoundingClientRect();
  const point = editor.view.posAtCoords({
    left: Math.max(rect.left, contentRect.left) + 1,
    top: Math.max(rect.top, contentRect.top) + 1,
  });
  if (point === null) return null;
  return {
    position: prepared.transaction.mapping.map(point.pos),
    top: editor.view.coordsAtPos(point.pos).top,
  };
}

function rebuildEditor(
  editor: Editor,
  prepared: PreparedCollaborationTransaction | null,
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
  if (
    fallbackBinding !== null &&
    fallbackBinding.doc === doc &&
    fallbackBinding.fragment === fragment &&
    fallbackBinding.awareness === awareness
  )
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
        ArtifactHandoffGuard,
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
    editor.view.updateState(editor.state);
  }, [editor, placeholderText, titlePlaceholderText]);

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
    const isChild = (event: Event) =>
      event.target instanceof Element &&
      event.target.closest(".cm-editor") !== null;
    const start = (event: CompositionEvent) => {
      if (isChild(event)) return;
      composing.current = true;
    };
    const end = (event: CompositionEvent) => {
      if (!isChild(event)) composing.current = false;
      wake();
    };
    const transaction = () => {
      wake();
    };
    const endDrag = () => {
      wake();
    };
    root.addEventListener("compositionstart", start);
    root.addEventListener("compositionend", end);
    root.addEventListener("dragend", endDrag);
    editor.on("transaction", transaction);
    const stopChildChanges = observeEditorChildChanges(editor, wake);
    return () => {
      root.removeEventListener("compositionstart", start);
      root.removeEventListener("compositionend", end);
      root.removeEventListener("dragend", endDrag);
      editor.off("transaction", transaction);
      stopChildChanges();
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
      let mutations = 0;
      let installBaseline = 0;
      let structuralChange = false;
      let outgoingMutations = 0;
      let appendedChange = false;
      const onMutation = (transaction: Y.Transaction) => {
        // A selection update can open a Yjs transaction without writing.
        if (
          transaction.changed.size === 0 &&
          transaction.deleteSet.clients.size === 0 &&
          transaction.beforeState.size === transaction.afterState.size &&
          Array.from(transaction.afterState).every(
            ([client, clock]) => transaction.beforeState.get(client) === clock,
          )
        )
          return;
        mutations += 1;
        for (const type of transaction.changed.keys()) {
          let parent: typeof type | null = type;
          while (parent !== null && !Object.is(parent, binding.fragment)) {
            parent = parent.parent;
          }
          if (parent === null) structuralChange = true;
        }
      };
      binding.doc.on("afterTransaction", onMutation);
      let observing = true;
      const stopObserving = () => {
        if (!observing) return;
        observing = false;
        binding.doc.off("afterTransaction", onMutation);
      };
      const assertFresh = () => {
        if (
          structuralChange ||
          outgoingMutations !== 0 ||
          (!appendedChange && mutations !== installBaseline)
        )
          throw new Error("Binding changed during handoff");
      };
      const prepare = (): PreparedCollaborationTransaction | null =>
        prepareGuardedCollaborationTransaction(editor, binding, user, {
          assertFresh,
          withWriteback: (write) => {
            appendedChange = true;
            write();
            const projection = readArtifactDocument(
              binding.fragment,
              editor.schema,
              {
                omitElements: new Set(),
                trackNode: undefined,
              },
            );
            const successor =
              projection.childCount === 0
                ? (projection.type.createAndFill() ?? projection)
                : projection;
            if (!editor.state.doc.eq(successor))
              throw new Error(
                "Successor projection differs after normalization",
              );
          },
        });
      let initial: PreparedCollaborationTransaction | null;
      try {
        initial = prepare();
      } catch {
        stopObserving();
        return null;
      }
      if (initial === null) {
        stopObserving();
        return null;
      }
      let prepared = initial;
      const outgoingBinding = editorYjsBinding(editor);
      const outgoingFragment = outgoingBinding?.type;
      const outgoingDoc = outgoingBinding?.doc;
      const observeOutgoingDoc =
        outgoingDoc !== undefined && outgoingDoc !== binding.doc;
      const observeOutgoing =
        outgoingFragment !== undefined && outgoingFragment !== binding.fragment;
      const onOutgoingMutation = () => {
        outgoingMutations += 1;
      };
      const scroller = scrollContainerRef?.current ?? null;
      const scrollTop = scroller?.scrollTop ?? 0;
      let status: "prepared" | "installed" | "disposed" | "failed" = "prepared";
      const validate = () => status === "prepared" && !editor.isDestroyed;
      return {
        install: () => {
          if (!validate()) throw new Error("Stale editor handoff");
          status = "installed";
          installBaseline = mutations;
          structuralChange = false;
          if (observeOutgoingDoc) outgoingDoc.on("update", onOutgoingMutation);
          else if (observeOutgoing)
            outgoingFragment.observeDeep(onOutgoingMutation);
          withCleanup(
            () => {
              if (installBaseline !== 0) {
                const refreshed = prepare();
                if (refreshed === null)
                  throw new Error("Cannot refresh successor projection");
                prepared.dispose();
                prepared = refreshed;
              }
              let anchor: {
                position: number;
                readonly top: number;
              } | null = null;
              try {
                anchor = readScrollAnchor(editor, scroller, prepared);
              } catch {
                anchor = null;
              }
              focusHandover?.capture(editor);
              captureCollaborationAnchors(editor, prepared.transaction);
              withHandoffGuard(editor, () => {
                // Stop outgoing Yjs observers before ProseMirror retires cursor views.
                outgoingBinding?.destroy();
                const releaseCandidate = holdEditorPresence(
                  binding.awareness,
                  user,
                );
                withCleanup(() => {
                  detachCollaborationViews(editor.view);
                  transferArtifactEditorPresence(
                    editor,
                    binding.awareness,
                    user,
                  );
                  assertFresh();
                  const mapAppendedTransactions = ({
                    transaction,
                    appendedTransactions,
                  }: {
                    readonly transaction: Transaction;
                    readonly appendedTransactions?: readonly Transaction[];
                  }) => {
                    if (transaction !== prepared.transaction || anchor === null)
                      return;
                    for (const appended of appendedTransactions ?? [])
                      anchor.position = appended.mapping.map(anchor.position);
                  };
                  editor.on("transaction", mapAppendedTransactions);
                  withCleanup(
                    () => editor.view.dispatch(prepared.transaction),
                    () => editor.off("transaction", mapAppendedTransactions),
                  );
                  assertFresh();
                }, releaseCandidate);
                publishFocusedCursor(editor, binding);
                if (scroller !== null) {
                  scroller.scrollTop =
                    anchor === null
                      ? scrollTop
                      : scrollTop +
                        editor.view.coordsAtPos(anchor.position).top -
                        anchor.top;
                }
                assertFresh();
              });
            },
            () => {
              if (observeOutgoingDoc)
                outgoingDoc.off("update", onOutgoingMutation);
              else if (observeOutgoing)
                outgoingFragment.unobserveDeep(onOutgoingMutation);
              stopObserving();
            },
          );
        },
        dispose: () => {
          if (status !== "prepared") return;
          status = "disposed";
          stopObserving();
          prepared.dispose();
        },
        fallback: (error) => {
          if (status === "disposed" || status === "failed") return;
          status = "failed";
          stopObserving();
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
      !editor.view.composing &&
      flushEditorDOM(editor.view) &&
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
    if (
      previous.doc === doc &&
      previous.fragment === fragment &&
      previous.awareness === awareness
    )
      return;
    if (editor === null || editor.isDestroyed) return;
    previousBodyProps.current = { doc, fragment, awareness };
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
