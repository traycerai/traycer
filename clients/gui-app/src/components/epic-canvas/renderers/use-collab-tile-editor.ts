import { useEditor, type Editor } from "@tiptap/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Extension } from "@tiptap/core";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import type { Slice } from "@tiptap/pm/model";
import * as Y from "yjs";
import { absolutePositionToRelativePosition } from "@tiptap/y-tiptap";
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
import {
  writeUnboundInput,
  type TypedStep,
} from "@/editor-core/write-unbound-input";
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

interface PreparedEditorInstall {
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

function reportEditorFault(message: string): void {
  captureReportIssueError({
    error: new Error(message),
    componentStack: null,
    errorCode: null,
    sourceAction: "Canvas tile",
  });
}

function rebuildEditor(
  editor: Editor,
  prepared: PreparedCollaborationTransaction | null,
  recreate: () => void,
  reportFault: boolean,
): void {
  try {
    if (reportFault) reportEditorFault("Editor installation failed");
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

/** A rebuild after a failed install, held while a word is being composed. */
interface HeldRebuild {
  /** The composition ended: rebuild the editor on the successor. */
  readonly run: () => void;
  /** The editor is going away before the composition ended. */
  readonly discard: () => void;
}

/**
 * Holds `rebuild` until the composition ends, because rebuilding replaces the
 * view and would end the word. A failed install can leave the editor with no
 * live collaboration binding; what is typed until then reaches no document.
 * Its steps are kept, as typed, and written to the successor before the
 * rebuild, or when the hold is discarded.
 */
function holdRebuild(
  editor: Editor,
  successor: CollaborationBinding,
  prepared: PreparedCollaborationTransaction,
  rebuild: () => void,
): HeldRebuild {
  const unboundSince =
    editorYjsBinding(editor)?.prosemirrorView === editor.view
      ? null
      : editor.state.doc;
  const typed: TypedStep[] = [];
  const record = ({
    transaction,
    appendedTransactions,
  }: {
    readonly transaction: Transaction;
    readonly appendedTransactions: readonly Transaction[];
  }) => {
    for (const applied of [transaction, ...appendedTransactions])
      applied.steps.forEach((step, index) => {
        typed.push({ step, before: applied.docs[index] });
      });
  };
  if (unboundSince !== null) editor.on("transaction", record);
  const carryTyped = () => {
    try {
      // The flush's own step is typed too, so it is recorded before stopping.
      if (!editor.isDestroyed) flushEditorDOM(editor.view);
      editor.off("transaction", record);
      if (
        unboundSince !== null &&
        !writeUnboundInput(successor, unboundSince, typed)
      )
        reportEditorFault("Typed words were left out after a failed install");
    } catch {
      reportEditorFault(
        "Typed words could not be carried after a failed install",
      );
    }
  };
  return {
    run: () => {
      carryTyped();
      rebuild();
    },
    discard: () => {
      carryTyped();
      try {
        prepared.dispose();
      } finally {
        reportEditorFault("Editor installation failed");
      }
    },
  };
}

function createEditorCallbackBridge(initial: {
  readonly onCommentShortcut: ((editor: Editor) => boolean) | null;
  readonly placeholderText: string;
  readonly titlePlaceholderText: string;
}) {
  let current = initial;
  return {
    update: (next: typeof initial) => {
      current = next;
    },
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
/** Pastes made by {@link pasteHtmlKeepingSelection}. */
const keepSelectionOnEmptyPaste = new WeakSet<ClipboardEvent>();

/** Whether a slice brings in any text or leaf node, such as a rule or a mention. */
function sliceHasContent(slice: Slice): boolean {
  let leaves = 0;
  slice.content.descendants((node) => {
    if (node.isLeaf) leaves += 1;
    return leaves === 0;
  });
  return leaves > 0;
}

/**
 * Pastes `html` through the editor's own clipboard parser. One that brings in
 * no text and no leaf node, only empty blocks, leaves the selection alone
 * instead of replacing it.
 */
export function pasteHtmlKeepingSelection(editor: Editor, html: string): void {
  const event = new ClipboardEvent("paste");
  keepSelectionOnEmptyPaste.add(event);
  editor.view.pasteHTML(html, event);
}

export function useCollabTileEditor(
  params: UseCollabTileEditorParams,
): Editor | null {
  const {
    doc,
    fragment,
    awareness,
    editable,
    user,
    onCommentShortcut,
    anchorScope,
    placeholderText,
    titlePlaceholderText,
    focusHandover,
    registerHandoff,
  } = params;
  const [latest] = useState(() =>
    createEditorCallbackBridge({
      onCommentShortcut,
      placeholderText,
      titlePlaceholderText,
    }),
  );
  useLayoutEffect(() => {
    latest.update({
      onCommentShortcut,
      placeholderText,
      titlePlaceholderText,
    });
  }, [latest, onCommentShortcut, placeholderText, titlePlaceholderText]);
  const [generation, setGeneration] = useState(0);
  const [fallbackBinding, setFallbackBinding] =
    useState<CollaborationBinding | null>(null);
  const composing = useRef(false);
  const heldRebuild = useRef<HeldRebuild | null>(null);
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
        handlePaste: (_view, event, slice) =>
          keepSelectionOnEmptyPaste.has(event) && !sliceHasContent(slice),
      },
    },
    // `user.name` / `user.color` intentionally not in deps - caret identity
    // is advertised through awareness without a full editor rebuild.
    [generation, anchorScope?.epicId, anchorScope?.artifactId],
  );

  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.view.updateState(editor.state);
  }, [editor, placeholderText, titlePlaceholderText]);

  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    const nextEditable = editable;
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
    // On compositionend this runs after ProseMirror's own flush, so the
    // committed characters are in the document before a held rebuild.
    const wake = () => {
      if (wakeQueued) return;
      wakeQueued = true;
      queueMicrotask(() => {
        wakeQueued = false;
        if (editor.isDestroyed) return;
        const held = heldRebuild.current;
        if (held !== null && !composing.current && !editor.view.composing) {
          heldRebuild.current = null;
          held.run();
          return;
        }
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
      const held = heldRebuild.current;
      heldRebuild.current = null;
      held?.discard();
    };
  }, [editor]);

  // The in-place install keeps the view, so a swap that leaves the document
  // as it is does not wait for a composition to end: ProseMirror keeps a
  // composition that a transaction does not touch. A swap that changes the
  // document could touch the word being composed, so it waits for the word.
  // An editor waiting to be rebuilt takes no install.
  const prepareInstall = useCallback(
    (binding: CollaborationBinding): PreparedEditorInstall | null => {
      if (editor === null || editor.isDestroyed || heldRebuild.current !== null)
        return null;
      const composingWord = () => composing.current || editor.view.composing;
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
      if (composingWord() && initial.transaction.docChanged) {
        stopObserving();
        initial.dispose();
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
                if (composingWord() && prepared.transaction.docChanged)
                  throw new Error("Successor changed during a composition");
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
                  editor.view.dispatch(prepared.transaction);
                  assertFresh();
                }, releaseCandidate);
                publishFocusedCursor(editor, binding);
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
          const rebuild = () =>
            rebuildEditor(
              editor,
              prepared,
              () => setGeneration((value) => value + 1),
              true,
            );
          if (composing.current || editor.view.composing)
            heldRebuild.current = holdRebuild(
              editor,
              binding,
              prepared,
              rebuild,
            );
          else rebuild();
        },
      };
    },
    [editor, focusHandover, user],
  );

  // The flush puts the characters composed so far into the document, so the
  // capture that follows a drain carries them.
  const drain = useCallback(
    () =>
      editor !== null &&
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
  useLayoutEffect(() => {
    if (
      editor === null ||
      editor.isDestroyed ||
      ownsBinding({ doc, fragment, awareness })
    )
      return;
    // A managed live binding moves in prepareInstall. Only an unmanaged surface
    // or a binding destroyed by legacy replacement or explicit reset needs rebuilding.
    if (
      registerHandoff !== undefined &&
      editorYjsBinding(editor)?.doc.isDestroyed !== true
    )
      return;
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
  }, [
    editor,
    doc,
    fragment,
    awareness,
    focusHandover,
    ownsBinding,
    registerHandoff,
  ]);
  return editor;
}
