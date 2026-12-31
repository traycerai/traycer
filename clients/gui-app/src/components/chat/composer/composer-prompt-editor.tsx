import {
  FirstChatInstance,
  useFirstChatHidden,
} from "@/components/epic-canvas/first-chat-pending";
import {
  ChatFirstPaintContext,
  ChatReadyForTypingContext,
  useHoldChatPaint,
} from "../chat-first-paint";
import {
  memo,
  use,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEventHandler,
  type DependencyList,
  type DragEventHandler,
  type KeyboardEventHandler,
  type Ref,
} from "react";
import { markStartupComposerReady } from "@/lib/perf/startup-marks";
import { isAndroid, isiOS, isSafari, type Editor } from "@tiptap/core";
import { skipTrailingNodeMeta } from "@tiptap/extensions/trailing-node";
import { EditorContent, useEditor, type UseEditorOptions } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState, Selection, type Transaction } from "@tiptap/pm/state";
import {
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { GuiHarnessId } from "@traycer/protocol/host/index";

import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import {
  createComposerEditorIncarnation,
  type ComposerEditorIncarnation,
} from "@/lib/composer/composer-editor-incarnation";
import type { MentionAttachment } from "@/lib/composer/types";
import type {
  ComposerFileAttachmentAttrs,
  FileNodeSettlement,
} from "@/lib/composer/file-attachments";
import { noteWritingGone, noteWritten } from "@/lib/epics/writing-in-task";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";
import { useComposerFocusSurfaceId } from "@/components/home/composer/composer-focus-surface-context";
import { registerComposerFocus } from "@/lib/composer/composer-focus-registry";
import {
  cancelPrimaryFocusIntent,
  handlePrimaryFocus,
  requestPrimaryFocusIfEligible,
} from "@/lib/focus/primary-focus-coordinator";
import {
  normalizeComposerContent,
  normalizeComposerContentWithSelection,
  type NormalizedComposerContent,
} from "@/lib/composer/composer-content-normalizer";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import { usePaneFocusProbe } from "@/components/epic-tabs/pane-visibility-context";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";

import { buildComposerExtensions } from "./editor/editor-config";
import { attachedPrQuoteNodes } from "./editor/extensions/attached-pr-quote-extension";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import {
  composerDocumentJson,
  withBareCode,
} from "./editor/extensions/dropped-path-extension";
import { useComposerCompositionReport } from "./composer-composition";
import { ComposerStartupTextContext } from "./composer-startup-text-context";
import { useComposerChipSelection } from "@/lib/composer/composer-chip-selection";
import type {
  PastedComposerImage,
  PastedComposerImageOutcome,
} from "./editor/extensions/chat-paste-handler";
import {
  appendMentionAttachmentCommand,
  insertMentionAttachmentCommand,
  mentionSuggestionPluginKey,
} from "./editor/extensions/mention-extension";
import {
  skillSuggestionPluginKey,
  slashSuggestionPluginKey,
} from "./editor/extensions/slash-command-extension";
import {
  insertPathSpansCommand,
  appendImageAttachmentsCommand,
  insertImageAttachmentsCommand,
  type ImageAttachmentPlace,
  type PathInsertionCommit,
} from "@/hooks/composer/use-composer-paste";
import type {
  ImageAttachmentAttrs,
  ImageAttachmentRewrite,
} from "./editor/extensions/image-attachment-extension";
import type { ComposerPickerStore } from "./picker/composer-picker-store";
import { SkillReviewCard } from "./skill-review-card";
import {
  bumpComposerDraftGeneration,
  composerDraftGeneration,
} from "@/lib/composer/composer-draft-generation";

import {
  applyComposerAttachmentResult,
  authorComposerCommand,
  beginComposerInput,
  isAuthoredComposerUpdate,
} from "@/lib/composer/composer-authored-edit";

const composerEditorIncarnations = new WeakMap<
  Editor,
  ComposerEditorIncarnation
>();

/**
 * `useEditor` typed as it behaves. Its `immediatelyRender` overload promises
 * an editor on every render, but the instance manager destroys one whose
 * component has not run its passive effects within a millisecond of the
 * render (hidden by a Suspense boundary, or a commit whose passive effects run
 * a task later), drops it (`null`), and builds the next when those effects
 * run. Until the drop, the committed editor is non-null and destroyed.
 */
const useComposerEditor: (
  options: UseEditorOptions,
  deps: DependencyList,
) => Editor | null = useEditor;

/**
 * Each quote and image goes in or out on its own, so that a place in the text
 * someone holds, such as where a file is still to go, stays where it is.
 */
function changeAttachedNodes(tr: Transaction, next: ProseMirrorNode): void {
  const attached = [...attachedPrQuoteNodes(tr.doc)];
  const wanted = [...attachedPrQuoteNodes(next)];
  const adding = wanted.length > attached.length;
  let position = 0;
  while (attached.length + wanted.length > 0) {
    const held = attached.at(0);
    const quote = wanted.at(0);
    if (quote !== undefined && held?.eq(quote) === true) {
      attached.shift();
      wanted.shift();
      position += quote.nodeSize;
    } else if (quote !== undefined && (adding || held === undefined)) {
      wanted.shift();
      tr.insert(position, quote);
      position += quote.nodeSize;
    } else if (held !== undefined) {
      attached.shift();
      tr.delete(position, position + held.nodeSize);
    }
  }
  let inserted = -1;
  let start = tr.doc.content.findDiffStart(next.content);
  while (start !== null) {
    const added = next.nodeAt(start);
    const removed = tr.doc.nodeAt(start);
    if (isAttachedImage(added) && start > inserted) {
      tr.insert(start, added);
      inserted = start;
    } else if (!isAttachedImage(added) && isAttachedImage(removed)) {
      tr.delete(start, start + removed.nodeSize);
    } else {
      tr.replaceWith(0, tr.doc.content.size, next.content);
      return;
    }
    start = tr.doc.content.findDiffStart(next.content);
  }
}

function isAttachedImage(
  node: ProseMirrorNode | null,
): node is ProseMirrorNode {
  return (
    node?.type.name === "imageAttachment" ||
    node?.type.name === "attachmentGroup"
  );
}

function isEditorDomEligible(editor: Editor): boolean {
  return (
    !editor.isDestroyed &&
    editor.view.dom.isConnected &&
    editor.view.dom.closest('[aria-hidden="true"], [inert]') === null
  );
}

/** Compare an ID-boundary projection in the live editor schema when needed. */
function equivalentHostContent(
  editor: Editor,
  normalized: NormalizedComposerContent | null,
  shouldCompare: boolean,
): boolean | null {
  if (!shouldCompare) return null;
  if (normalized === null) return true;
  try {
    return editor.schema.nodeFromJSON(normalized.content).eq(editor.state.doc);
  } catch {
    // Let the normal projection handle invalid content.
    return null;
  }
}

/** Place an accepted null caret after all appended document transactions. */
function placeHostCaretAtEnd(editor: Editor): void {
  const transaction = editor.state.tr;
  transaction.setMeta("addToHistory", false);
  transaction.setMeta("preventUpdate", true);
  transaction.setMeta(skipTrailingNodeMeta, true);
  transaction.setSelection(Selection.atEnd(transaction.doc));
  editor.view.dispatch(transaction);
}

/**
 * Moves focus into the editor at once, before an edit the person makes by
 * dropping something into a box they had not focused. Tiptap's own focus
 * waits a frame, and until focus lands the edit belongs to whichever chat was
 * focused before: a restored draft that only takes its own chat's edits
 * would refuse it, and the edit would be lost.
 */
function focusBeforeDroppedEdit(editor: Editor): void {
  if (!editor.view.hasFocus()) editor.view.focus();
}

function focusComposerAtEnd(
  editor: Editor,
  scroll: "reveal-caret" | "hold-view",
): void {
  const dom = editor.view.dom;
  editor.view.dispatch(
    editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)),
  );
  if (scroll === "hold-view") {
    // Tiptap's own focus scrolls every scroller holding the editor: a
    // frame later to the caret, and at once on phones (no
    // `preventScroll`). ProseMirror's own focus never scrolls.
    editor.view.focus();
    return;
  }
  // Keep the in-gesture focus that opens a phone keyboard, and scroll the
  // caret on a later frame. Tiptap's focus command also queues a second
  // `view.focus()` on a frame it never cancels, so a Tab that has already
  // left the composer is pulled back.
  if (isiOS() || isAndroid()) {
    dom.focus();
  } else if (isSafari()) {
    dom.focus({ preventScroll: true });
  }
  editor.view.focus();
  window.requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    const active = document.activeElement;
    if (active !== dom && (active === null || !dom.contains(active))) return;
    editor.commands.scrollIntoView();
  });
}

function incarnationForEditor(editor: Editor): ComposerEditorIncarnation {
  const existing = composerEditorIncarnations.get(editor);
  if (existing !== undefined) return existing;

  const created = createComposerEditorIncarnation();
  composerEditorIncarnations.set(editor, created);
  return created;
}

export interface ComposerPromptEditorHandle {
  /**
   * Whether a live Tiptap editor is behind this handle. `useEditor` builds it
   * in the component's first render, and destroys it, then drops it, when the
   * component has not reached its passive effects in time (unmounted, hidden
   * by a Suspense boundary, or a commit whose effects ran a task later) until
   * the component reconnects and builds the next. Every method below that
   * writes or focuses silently no-ops without a live one; the reads answer
   * from the last document. Callers that must not lose a write (the
   * draft-reset bridge) check this instead of treating a non-null handle as
   * "ready".
   */
  readonly isReady: () => boolean;
  /**
   * Identity of the actual Tiptap editor behind this capability facade.
   * Stable across facade replacement; changes only when the editor is
   * genuinely recreated. Returns `null` while the editor is not ready.
   */
  readonly getEditorIncarnation: () => ComposerEditorIncarnation | null;
  readonly focus: () => void;
  /**
   * Focuses with the caret at the end. `"reveal-caret"` lets the editor
   * scroll every scroller holding it until the caret shows; `"hold-view"`
   * moves no scroller, for an editor inside a transcript the reader is
   * following.
   */
  readonly focusAtEnd: (scroll: "reveal-caret" | "hold-view") => void;
  readonly hasFocus: () => boolean;
  readonly getJSON: () => JsonContent;
  readonly isEmpty: () => boolean;
  readonly clear: () => void;
  /**
   * Which draft the editor holds: bumped by `clear` (an accepted send) and
   * by a content replacement, so work started against one draft can tell it
   * has been superseded (`composer-draft-generation.ts`).
   */
  readonly draftGeneration: () => number;
  /**
   * Replace the document and notify the owner via the normal `onDocumentChange`
   * signal (a real editor-level document mutation). The landing and new-
   * conversation composers use this path; chat records its canonical
   * replacement first and then uses {@link syncContent}.
   */
  readonly setContent: (
    content: JsonContent,
    selection: { readonly from: number; readonly to: number } | null,
  ) => void;
  /**
   * Replace the document WITHOUT emitting `onDocumentChange` - for an owner
   * that already recorded this exact replacement against its own canonical
   * store (e.g. the chat draft store's resetEpoch bridge) before pushing it
   * into the live editor to match. An echoed `onDocumentChange` here would
   * double-count one external replacement as two document mutations.
   * With no supplied selection, report the end caret chosen by the editor.
   */
  readonly syncContent: (
    content: JsonContent,
    selection: { readonly from: number; readonly to: number } | null,
  ) => void;
  /** Apply an accepted host draft without focusing, callbacks, or an undo step. */
  readonly projectHostDraft: (
    content: JsonContent,
    selection: { readonly from: number; readonly to: number } | null,
    bodyChanged: boolean,
    options: {
      readonly resetHistory: boolean;
      readonly applySelection: boolean;
      readonly applySelectionIfEquivalent: boolean;
    },
  ) => boolean;
  /**
   * As {@link syncContent}, and the undo history starts again from this
   * document: for a clear, which no undo or redo may reverse.
   * Resets do not report selection changes.
   */
  readonly resetContent: (
    content: JsonContent,
    selection: { readonly from: number; readonly to: number } | null,
  ) => void;
  /**
   * Inserts image attachments at the caret, or at the end of the document
   * with the selection left where it is (`at`).
   */
  readonly insertImageAttachments: (
    attrs: ReadonlyArray<ImageAttachmentAttrs>,
    at: ImageAttachmentPlace,
  ) => void;
  /**
   * Insert an existing @-mention attachment at the preserved caret, focusing
   * the editor, or at the end of the document (`end`, see
   * `appendMentionAttachmentCommand`) without moving the focus.
   */
  readonly insertMentionAttachment: (
    mention: MentionAttachment,
    where: "caret" | "end",
  ) => boolean;
  /**
   * Starts a path-insertion job anchored to the current caret. The returned
   * one-shot `commit` maps that position through intervening editor changes
   * and returns `false` if the editor was destroyed before resolution.
   */
  readonly beginPathInsertion: () => PathInsertionCommit | null;
  readonly removeImageAttachmentById: (id: string) => void;
  /**
   * Puts in the document as taking attachments off, or an undo of that, leaves
   * it. Only the blocks that differ change, so the caret and whatever is still
   * on its way into the draft stay.
   */
  readonly changeAttachments: (content: JsonContent) => void;
  /**
   * Insert one pending file node at the caret. `false` when the editor is gone,
   * so the caller uploads nothing. The node's later life (stored, or removed on
   * a failed upload) is its node view's, not the handle's.
   */
  readonly insertFileAttachment: (
    attrs: ComposerFileAttachmentAttrs,
  ) => boolean;
  /**
   * Apply an upload's outcome to the file node `id` in the live document.
   * `false` when the editor is not ready or holds no such node; the caller then
   * settles the persisted draft instead.
   */
  readonly settleFileAttachment: (
    id: string,
    settlement: FileNodeSettlement,
  ) => boolean;
  /**
   * Flip a pending base64 image node (located by `id`) to its stored content
   * hash IN PLACE, preserving its document position. A landing paste inserts
   * image nodes in order carrying `b64content`; each node's background
   * prepare+hash+store job calls this to convert it to `{hash}` once bytes are
   * durable. The rewrite carries the prepared metadata alongside the hash,
   * because preparation may have re-encoded the bytes the hash addresses.
   * Returns the command's result: `false` when no node with that id exists (the
   * user removed the pending node before the write settled, or the editor is
   * gone) so the caller can reclaim the now-unrooted bytes.
   */
  readonly rewriteImageAttachmentHashById: (
    id: string,
    rewrite: ImageAttachmentRewrite,
  ) => boolean;
  /**
   * Insert a finalized dictation segment at the caret (with a trailing space
   * so consecutive segments don't run together). Focuses first so the
   * insertion lands at the live cursor and the caret advances past it -
   * sequential segments append cleanly.
   */
  readonly insertDictatedText: (text: string) => void;
  /**
   * Insert `text` at the caret as typed, one paragraph per line, with nothing
   * read into it: no markup, link, mention, path or attachment.
   */
  readonly insertPlainText: (text: string) => void;
  /**
   * Fully exit whichever `@`/`/` suggestion picker is currently open (clearing
   * the plugin's active range/decoration and closing the picker menu), and
   * report whether one was open. Lets a surrounding surface (e.g. a dialog)
   * treat Escape as "close the picker" without the editor's own keydown - see
   * the New Conversation modal, where Radix would otherwise swallow the Escape.
   */
  readonly dismissActiveSuggestion: () => boolean;
}

export interface ComposerPromptEditorProps {
  readonly initialContent: JsonContent;
  readonly initialSelection: {
    readonly from: number;
    readonly to: number;
  } | null;
  readonly pickerStore: ComposerPickerStore;
  readonly placeholder: string;
  /** The box's accessible name when it is not its placeholder. */
  readonly accessibleName?: string;
  readonly editorClassName: string | undefined;
  readonly stabilizeImageAttachmentCaret: boolean;
  readonly isActive: boolean;
  readonly disabled: boolean;
  /** `null` for a box with no slash commands. */
  readonly slashProviderId: GuiHarnessId | null;
  readonly preserveMessagePaste?: boolean;
  readonly hasPastedImageBytes: ((hash: string) => boolean) | null;
  /**
   * Landing-only: validates a paste's inline-base64 images + starts their
   * in-place background ingest jobs, returning a verdict per image. `null` on
   * chat surfaces, where base64 nodes are inserted verbatim. See
   * `ChatPasteHandlerDeps`.
   */
  readonly ingestPastedComposerImages:
    | ((
        images: ReadonlyArray<PastedComposerImage>,
      ) => ReadonlyArray<PastedComposerImageOutcome>)
    | null;
  /** An editor mutation caused by typing, editor commands, or a drop/paste. */
  readonly onAuthoredDocumentChange?:
    | ((before: () => JsonContent | undefined) => void)
    | undefined;
  /**
   * A real document mutation (Tiptap's own `docChanged`-gated `update` event -
   * typing, pasting, an image insert/remove, or a programmatic `setContent`).
   * Never fired for a caret-only move; see `onSelectionChange`.
   */
  readonly onDocumentChange: (
    content: JsonContent,
    selection: { readonly from: number; readonly to: number },
  ) => void;
  /**
   * Input in the focused editor, or unfocused dictation; reports whether the
   * document was empty beforehand. Excludes programmatic setContent/syncContent.
   */
  readonly onUserInput?: (wasEmpty: boolean) => void;
  /**
   * Caret/selection moved. Deliberately carries no `content` - a
   * selection-only event must never serialize the document (it can carry
   * multi-megabyte inline images), so this never calls `getJSON()`.
   * `documentChanged`: the same transaction changed the document, and
   * `onDocumentChange` follows with this selection.
   */
  readonly onSelectionChange: (
    selection: { readonly from: number; readonly to: number },
    documentChanged: boolean,
  ) => void;
  readonly onSubmit: (source: ChatComposerSubmitSource) => void;
  readonly onPaste: ClipboardEventHandler<HTMLElement>;
  readonly onDragOver: DragEventHandler<HTMLElement>;
  readonly onDrop: DragEventHandler<HTMLElement>;
  readonly onKeyDown: KeyboardEventHandler<HTMLElement> | undefined;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
  /**
   * Fired once per editor instance, after the commit that first shows it,
   * when the handle's methods stop no-oping. Ref mutations are invisible to
   * the owner's render cycle, so owners that must react to readiness (the
   * draft-reset bridge's handle-ready catch-up) take this explicit signal.
   */
  readonly onEditorReady: (() => void) | null;
  readonly ref?: Ref<ComposerPromptEditorHandle>;
}

interface ComposerTransactionEvent {
  readonly transaction: Transaction;
  readonly appendedTransactions: Transaction[];
}

function subscribeToComposerTransactions(
  editor: Editor,
  listener: (event: ComposerTransactionEvent) => void,
): () => void {
  editor.on("transaction", listener);
  return () => editor.off("transaction", listener);
}

function usePastedImageBytesPresenceGetter(
  hasPastedImageBytes: ((hash: string) => boolean) | null,
): () => ((hash: string) => boolean) | null {
  const latest = useRef(hasPastedImageBytes);
  useLayoutEffect(() => {
    latest.current = hasPastedImageBytes;
  }, [hasPastedImageBytes]);
  return useCallback(() => latest.current, []);
}

// Stable getter for the live placeholder, mirroring the presence-getter above.
// The Tiptap Placeholder decoration closes over this once (extensions build
// once) and re-reads it on each transaction, so a changing placeholder never
// rebuilds the editor. The layout effect lands the new value before the owner's
// no-op-transaction poke fires.
function usePlaceholderGetter(placeholder: string): () => string {
  const latest = useRef(placeholder);
  useLayoutEffect(() => {
    latest.current = placeholder;
  }, [placeholder]);
  return useCallback(() => latest.current, []);
}

function useIngestPastedComposerImagesGetter(
  ingestPastedComposerImages:
    | ((
        images: ReadonlyArray<PastedComposerImage>,
      ) => ReadonlyArray<PastedComposerImageOutcome>)
    | null,
): () =>
  | ((
      images: ReadonlyArray<PastedComposerImage>,
    ) => ReadonlyArray<PastedComposerImageOutcome>)
  | null {
  const latest = useRef(ingestPastedComposerImages);
  useLayoutEffect(() => {
    latest.current = ingestPastedComposerImages;
  }, [ingestPastedComposerImages]);
  return useCallback(() => latest.current, []);
}

function ComposerPromptEditorImpl(props: ComposerPromptEditorProps) {
  const inheritedSurfaceId = useComposerFocusSurfaceId();
  const fallbackSurfaceId = useId();
  const composerSurfaceId = inheritedSurfaceId ?? fallbackSurfaceId;
  const {
    initialContent,
    initialSelection,
    pickerStore,
    placeholder,
    accessibleName,
    editorClassName,
    stabilizeImageAttachmentCaret,
    isActive,
    disabled,
    slashProviderId,
    preserveMessagePaste = false,
    hasPastedImageBytes,
    ingestPastedComposerImages,
    onDocumentChange,
    onAuthoredDocumentChange,
    onUserInput,
    onSelectionChange,
    onSubmit,
    onPaste,
    onDragOver,
    onDrop,
    onKeyDown,
    onFocus,
    onBlur,
    onEditorReady,
    ref,
  } = props;
  useComposerChipSelection();
  const paneActivationFocusIntent = usePaneActivationFocusIntent();
  // The live half of `isActive` for the focus registry: a render-time flag can
  // be one commit stale when another surface selects a composer to focus.
  const isPaneFocusedNow = usePaneFocusProbe();
  const presence = useSurfacePresence(isActive);

  // Tiptap's `useEditor` extension chain is built once (`buildComposerExtensions`
  // is memoized with empty editor deps). The plugin closure inside calls
  // `onSubmit`/`onDocumentChange`/`onSelectionChange` long after extensions
  // were registered, so we feed it via refs that always point at the latest
  // prop. This is a *legitimate* latest-value-ref usage (closure into a static
  // external library plugin) - do not "fix" it by adding the callbacks to the
  // editor deps; that would rebuild Tiptap on every keystroke.
  const normalizedInitial = useMemo(
    () =>
      normalizeComposerContentWithSelection(initialContent, initialSelection),
    [initialContent, initialSelection],
  );
  const onSubmitRef = useRef(onSubmit);
  const onDocumentChangeRef = useRef(onDocumentChange);
  const onAuthoredDocumentChangeRef = useRef(onAuthoredDocumentChange);
  const onUserInputRef = useRef(onUserInput);
  const applyingContentRef = useRef(false);
  const projectingContentRef = useRef(false);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onEditorReadyRef = useRef(onEditorReady);
  const initialSelectionRef = useRef(normalizedInitial.selection);
  const initialAutofocusSelectionPreparedRef = useRef(false);
  /** A caret came from the draft: the restore at mount or an applied draft. */
  const caretPlacedRef = useRef(false);
  const startupText = use(ComposerStartupTextContext);
  const preparing = use(ChatFirstPaintContext) !== null;
  const covered = useFirstChatHidden(use(FirstChatInstance) ?? "");
  const waitingForInput =
    !use(ChatReadyForTypingContext) || startupText?.blocked === true;
  const isActiveRef = useRef(isActive);
  useLayoutEffect(() => {
    isActiveRef.current = isActive;
    // A picture can already be visible when Enter arrives. Use the submit
    // gate from that commit even before passive effects have run.
    onSubmitRef.current = onSubmit;
  }, [isActive, onSubmit]);
  useEffect(() => {
    onDocumentChangeRef.current = onDocumentChange;
    onAuthoredDocumentChangeRef.current = onAuthoredDocumentChange;
    onUserInputRef.current = onUserInput;
    onSelectionChangeRef.current = onSelectionChange;
    onEditorReadyRef.current = onEditorReady;
  });

  const [stableSubmitHolder] = useState<{
    readonly current: (source: ChatComposerSubmitSource) => void;
  }>(() => ({
    current: (source) => {
      onSubmitRef.current(source);
    },
  }));
  // Live placeholder source. The editor is built once, so a changing placeholder
  // (e.g. the mid-turn steer hint) flows through this stable getter rather than
  // rebuilding extensions; an effect below re-reads it via a no-op transaction.
  const getPlaceholder = usePlaceholderGetter(placeholder);
  const getHasPastedImageBytes =
    usePastedImageBytesPresenceGetter(hasPastedImageBytes);
  const getIngestPastedComposerImages = useIngestPastedComposerImagesGetter(
    ingestPastedComposerImages,
  );
  const extensions = useMemo(
    () =>
      buildComposerExtensions({
        pickerStore,
        getPlaceholder,
        onSubmit: stableSubmitHolder,
        slashProviderId,
        preserveMessagePaste,
        getHasPastedImageBytes,
        getIngestPastedComposerImages,
      }),
    [
      getHasPastedImageBytes,
      getPlaceholder,
      getIngestPastedComposerImages,
      pickerStore,
      slashProviderId,
      preserveMessagePaste,
      stableSubmitHolder,
    ],
  );

  const editorAttributesObject = useMemo(
    () =>
      editorAttributes(
        placeholder,
        accessibleName ?? placeholder,
        editorClassName,
      ),
    [accessibleName, editorClassName, placeholder],
  );
  const editor = useComposerEditor(
    {
      extensions,
      content: normalizedInitial.content,
      // Initial focus is coordinated by the guarded effect below. Tiptap's
      // intrinsic autofocus bypasses pane activation / restored-terminal
      // ownership checks.
      autofocus: false,
      // Built in this component's first render, so the commit that shows the
      // composer already holds an editor that can take focus, instead of one
      // created by a passive effect queued behind the rest of the surface's.
      immediatelyRender: true,
      editable: !disabled,
      editorProps: {
        attributes: editorAttributesObject,
        handleKeyDown(view) {
          beginComposerInput(view);
          return false;
        },
        handleTextInput(view) {
          beginComposerInput(view);
          return false;
        },
        handleDOMEvents: {
          input(view) {
            beginComposerInput(view);
            return false;
          },
          paste(view) {
            beginComposerInput(view);
            return false;
          },
          cut(view) {
            beginComposerInput(view);
            return false;
          },
          drop(view) {
            beginComposerInput(view);
            return false;
          },
        },
      },
      onUpdate({ editor: updatedEditor, transaction }) {
        const onUserInput = onUserInputRef.current;
        const onDocumentChange = onDocumentChangeRef.current;
        const onAuthoredDocumentChange = onAuthoredDocumentChangeRef.current;
        // setContent can emit an update depending on emitUpdate; it is not user input.
        if (!applyingContentRef.current && updatedEditor.isFocused) {
          const before = transaction.before;
          const wasEmpty =
            before.childCount === 0 ||
            (before.childCount === 1 &&
              before.firstChild?.isTextblock === true &&
              before.firstChild.content.size === 0);
          onUserInput?.(wasEmpty);
        }
        // Tiptap only fires `update` when a transaction actually changed the
        // document (gated internally on `docChanged` plus a structural
        // doc-equality check) - so every call here is a real mutation, never
        // a caret-only echo. `getJSON()` is safe precisely because of that
        // gate, not despite it.
        const authored =
          !applyingContentRef.current &&
          isAuthoredComposerUpdate(updatedEditor, transaction);
        onDocumentChange(composerDocumentJson(updatedEditor), {
          from: updatedEditor.state.selection.from,
          to: updatedEditor.state.selection.to,
        });
        if (authored)
          onAuthoredDocumentChange?.(() => {
            const before: unknown = transaction.before.toJSON();
            return isJsonContent(before, 0) ? withBareCode(before) : undefined;
          });
      },
      onSelectionUpdate({ editor: updatedEditor, transaction }) {
        if (projectingContentRef.current) return;
        // Never call `getJSON()` here - a selection-only event must not
        // serialize the document, which can carry multi-megabyte inline
        // images. Tiptap emits this before `update`, which it emits for the
        // same transaction exactly when the document changed and the
        // transaction did not set `preventUpdate`.
        onSelectionChangeRef.current(
          {
            from: updatedEditor.state.selection.from,
            to: updatedEditor.state.selection.to,
          },
          transaction.getMeta("preventUpdate") !== true &&
            !transaction.before.eq(updatedEditor.state.doc),
        );
      },
    },
    [],
  );

  useComposerCompositionReport(editor);

  // The caret restored here was read from the draft at mount, so it is not
  // reported back: a newer draft that arrived while the editor was being
  // built keeps its own caret.
  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed || caretPlacedRef.current) return;
    const selection = initialSelectionRef.current;
    if (selection === null) return;
    caretPlacedRef.current = true;
    withEditorGuard(projectingContentRef, () =>
      editor.commands.setTextSelection({
        from: selection.from,
        to: selection.to,
      }),
    );
  }, [editor]);

  useEffect(() => {
    if (preparing || editor === null || editor.isDestroyed) return;
    onEditorReadyRef.current?.();
    markStartupComposerReady();
  }, [editor, preparing]);

  useHoldChatPaint(editor === null);
  // Text typed while the window was starting lands where typing after the
  // start would: at the draft's caret, at its end when the draft keeps no
  // caret, and after a restored selection rather than over it. It runs in the
  // same task as the editor becoming ready and before its autofocus effect,
  // so no later key can reach the editor ahead of it. `take` first brings the
  // editor to the draft as it is now, so it waits for a live editor: one
  // Tiptap destroyed would drop the text. The insert is the person's own edit,
  // typed into a focused composer, and one undo step of its own; the next key
  // typed starts another.
  const startupHistory = useRef<number | null>(null);
  const deliverStartupText = useCallback(() => {
    if (editor === null || editor.isDestroyed || waitingForInput) return;
    const observe = startupText?.observe?.();
    const text = startupText?.take(preparing) ?? null;
    if (text === null) {
      if (!preparing && startupHistory.current !== null) {
        editor.view.dispatch(closeHistory(editor.state.tr));
        startupHistory.current = null;
      }
      return;
    }
    const active = document.activeElement;
    if (!preparing && (active === null || active === document.body))
      editor.view.focus();
    authorComposerCommand(editor, () =>
      editor
        .chain()
        .command(({ tr }) => {
          tr.setSelection(
            caretPlacedRef.current
              ? Selection.near(tr.doc.resolve(tr.selection.to), -1)
              : Selection.atEnd(tr.doc),
          );
          tr.insertText(text);
          // The whole startup prefix is one undo step even across layout
          // waits longer than the history plugin's grouping interval.
          if (startupHistory.current === null) {
            startupHistory.current = tr.time;
            closeHistory(tr);
          } else tr.setTime(startupHistory.current);
          return true;
        })
        .run(),
    );
    observe?.();
    if (!preparing) {
      editor.view.dispatch(closeHistory(editor.state.tr));
      startupHistory.current = null;
    }
  }, [editor, startupText, waitingForInput, preparing]);
  // For an ordinary editor let the whole mount finish first.
  useEffect(() => {
    if (!preparing) deliverStartupText();
  }, [preparing, deliverStartupText]);

  useEffect(() => {
    if (editor === null) return;
    // Tiptap's `setEditable` emits `update` unconditionally when told to -
    // bypassing the normal `docChanged` gate entirely - so toggling `disabled`
    // (e.g. the moment a submission starts) would otherwise fire a phantom
    // `onDocumentChange` for a document that never changed. Suppress it: this
    // call carries no content change to report.
    editor.setEditable(!disabled, false);
    if (disabled) {
      cancelPrimaryFocusIntent(
        (target) =>
          target.kind === "composer" && target.surfaceId === composerSurfaceId,
      );
    }
  }, [composerSurfaceId, editor, disabled]);

  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    return registerComposerFocus(
      composerSurfaceId,
      {
        focus: (isCurrent) => {
          if (editor.isDestroyed || editor.view.hasFocus()) return;
          // Focus at once, in the task that made this composer current, so a
          // key pressed right behind that gesture (New Task's shortcut) is
          // dispatched to the editor and not to the body. The frame after
          // places the selection where only the DOM was focused (Safari, a
          // phone), retries an editor that could not take focus yet, and
          // scrolls to the caret once laid out; it is cancellable, unlike
          // Tiptap's focus command, so it never pulls focus back from a
          // surface that has taken ownership since.
          let selectionPlaced = false;
          if (isiOS() || isAndroid()) {
            editor.view.dom.focus();
          } else if (isSafari()) {
            editor.view.dom.focus({ preventScroll: true });
          } else {
            editor.view.focus();
            selectionPlaced = editor.view.hasFocus();
          }
          if (editor.view.hasFocus()) {
            // Synchronous focus already satisfied and retired the composer
            // intent, so `isCurrent()` is false by the next frame. Keep
            // syncing ProseMirror selection and revealing the caret only while
            // this editor still owns focus.
            window.requestAnimationFrame(() => {
              if (
                !isEditorDomEligible(editor) ||
                !editor.isEditable ||
                !isPaneFocusedNow() ||
                !editor.view.hasFocus()
              ) {
                return;
              }
              if (!selectionPlaced) editor.view.focus();
              editor.commands.scrollIntoView();
            });
            return;
          }
          window.requestAnimationFrame(() => {
            if (editor.isDestroyed || !isCurrent()) return;
            editor.view.focus();
            editor.commands.scrollIntoView();
            if (editor.view.hasFocus()) {
              handlePrimaryFocus(editor.view.dom);
            }
          });
        },
        containsActiveElement: (activeElement) =>
          !editor.isDestroyed &&
          (activeElement === editor.view.dom ||
            (activeElement !== null &&
              editor.view.dom.contains(activeElement))),
        // A modal dialog aria-hides (and may inert) the chat behind it while
        // its own new-agent composer stays mounted, a disabled editor ignores
        // ProseMirror's `view.focus()` (which would strand an unfulfilled
        // intent), and an unfocused pane must never reclaim focus on reconcile.
        isEligible: () =>
          !editor.isDestroyed &&
          editor.isEditable &&
          isPaneFocusedNow() &&
          isEditorDomEligible(editor),
      },
      isActive,
      isPaneFocusedNow,
    );
  }, [composerSurfaceId, editor, isActive, isPaneFocusedNow]);

  useEffect(
    () => () => {
      cancelPrimaryFocusIntent(
        (target) =>
          target.kind === "composer" && target.surfaceId === composerSurfaceId,
      );
    },
    [composerSurfaceId],
  );

  // A request still parked for this composer goes when its surface does, as it
  // goes when the composer stops being active (`registerComposerFocus`).
  useEffect(
    () =>
      presence.whileAway(() => {
        cancelPrimaryFocusIntent(
          (target) =>
            target.kind === "composer" &&
            target.surfaceId === composerSurfaceId,
        );
        return undefined;
      }),
    [composerSurfaceId, presence],
  );

  const autofocus = useCallback((): void => {
    if (editor === null || editor.isDestroyed) return;
    if (covered || preparing || waitingForInput || !isPaneFocusedNow()) return;
    // Becoming the active composer is not a user gesture. On the installed
    // mobile app that alone must not raise the software keyboard; the explicit
    // focus paths (tapping the composer, restoring a draft, editing a message)
    // still do.
    if (isMobileApp()) return;
    if (editor.isFocused) return;
    if (paneActivationFocusIntent.shouldYieldAutoFocus()) return;
    const focusScope = editor.view.dom.closest(
      "[data-primary-focus-scope='true']",
    );
    if (
      focusScope !== null &&
      document.activeElement !== null &&
      focusScope.contains(document.activeElement)
    ) {
      return;
    }
    if (
      !initialAutofocusSelectionPreparedRef.current &&
      initialSelectionRef.current === null &&
      !caretPlacedRef.current
    ) {
      editor.commands.setTextSelection(editor.state.doc.content.size);
    }
    initialAutofocusSelectionPreparedRef.current = true;
    // This composer only, never the registry's inactive fallback, which could
    // focus (and so re-activate) a partner.
    requestPrimaryFocusIfEligible({
      kind: "composer",
      surfaceId: composerSurfaceId,
    });
  }, [
    composerSurfaceId,
    editor,
    isPaneFocusedNow,
    paneActivationFocusIntent,
    covered,
    waitingForInput,
    preparing,
  ]);

  useEffect(
    () =>
      presence.during(() => {
        autofocus();
        return undefined;
      }),
    [autofocus, presence],
  );

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    Object.entries(editorAttributesObject).forEach(([name, value]) => {
      editor.view.dom.setAttribute(name, value);
    });
  }, [editor, editorAttributesObject]);

  useEffect(() => {
    // The Placeholder decoration only re-reads the getter on a transaction. Poke
    // an empty one when the placeholder changes and the editor is showing it
    // (empty), so a mid-turn steer hint appears without waiting for a keystroke.
    // Skipped while non-empty to avoid disturbing an in-progress edit / IME.
    // `usePlaceholderGetter`'s layout effect has already landed the new value.
    if (editor !== null && !editor.isDestroyed && editor.isEmpty) {
      editor.view.dispatch(editor.state.tr);
    }
  }, [editor, placeholder]);

  const isReady = useCallback(
    () => editor !== null && !editor.isDestroyed,
    [editor],
  );

  const focus = useCallback(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.commands.focus();
  }, [editor]);

  const focusAtEnd = useCallback(
    (scroll: "reveal-caret" | "hold-view") => {
      if (editor === null || editor.isDestroyed) return;
      focusComposerAtEnd(editor, scroll);
    },
    [editor],
  );

  const hasFocus = useCallback(
    (): boolean => editor?.isFocused ?? false,
    [editor],
  );

  const getJSON = useCallback((): JsonContent => {
    if (editor === null) return normalizedInitial.content;
    return composerDocumentJson(editor);
  }, [editor, normalizedInitial.content]);

  const isEmpty = useCallback((): boolean => {
    if (editor === null) return true;
    return editor.isEmpty;
  }, [editor]);

  const draftGeneration = useCallback(
    () => (editor === null ? 0 : composerDraftGeneration(editor)),
    [editor],
  );

  const canFocusEditor = useCallback(
    (liveEditor: Editor): boolean =>
      isActiveRef.current &&
      !liveEditor.isDestroyed &&
      liveEditor.isEditable &&
      isPaneFocusedNow() &&
      isEditorDomEligible(liveEditor),
    [isPaneFocusedNow],
  );

  const clear = useCallback(() => {
    if (editor === null || editor.isDestroyed) return;
    // Whatever async work was filling THIS draft (a cross-host tab screenshot
    // still in flight) must not write into the empty one that replaces it.
    bumpComposerDraftGeneration(editor);
    withEditorGuard(applyingContentRef, () => {
      editor.commands.clearContent();
    });
    noteWritingGone(editor.view.dom);
    if (canFocusEditor(editor)) {
      focusComposerAtEnd(editor, "reveal-caret");
    }
  }, [canFocusEditor, editor]);

  const applyContent = useCallback(
    (
      content: JsonContent,
      selection: { readonly from: number; readonly to: number } | null,
      emitUpdate: boolean,
    ) => {
      if (editor === null || editor.isDestroyed) return;
      const normalized = normalizeComposerContentWithSelection(
        content,
        selection,
      );
      bumpComposerDraftGeneration(editor);
      withEditorGuard(applyingContentRef, () =>
        editor.commands.setContent(normalized.content, { emitUpdate }),
      );
      noteWritingGone(editor.view.dom);
      caretPlacedRef.current = true;
      if (normalized.selection !== null) {
        editor.commands.setTextSelection({
          from: normalized.selection.from,
          to: normalized.selection.to,
        });
      } else if (canFocusEditor(editor)) {
        focusComposerAtEnd(editor, "reveal-caret");
      } else {
        editor.view.dispatch(
          editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)),
        );
      }
    },
    [canFocusEditor, editor],
  );

  const setContent = useCallback(
    (
      content: JsonContent,
      selection: { readonly from: number; readonly to: number } | null,
    ) => {
      applyContent(content, selection, true);
    },
    [applyContent],
  );

  const syncContent = useCallback(
    (
      content: JsonContent,
      selection: { readonly from: number; readonly to: number } | null,
    ) => {
      if (editor === null || editor.isDestroyed) return;
      withEditorGuard(projectingContentRef, () =>
        applyContent(content, selection, false),
      );
      if (selection === null) {
        const { from, to } = editor.state.selection;
        onSelectionChangeRef.current({ from, to }, false);
      }
    },
    [applyContent, editor],
  );

  const projectHostDraft = useCallback(
    (
      content: JsonContent,
      selection: { readonly from: number; readonly to: number } | null,
      bodyChanged: boolean,
      options: {
        readonly resetHistory: boolean;
        readonly applySelection: boolean;
        readonly applySelectionIfEquivalent: boolean;
      },
    ) => {
      if (editor === null || editor.isDestroyed) return false;
      const hasLegacyGroup =
        content.type === "doc" &&
        content.content?.[0]?.type === "attachmentGroup";
      const normalized =
        bodyChanged || hasLegacyGroup
          ? normalizeComposerContentWithSelection(content, selection)
          : null;
      const equivalent = equivalentHostContent(
        editor,
        normalized,
        options.resetHistory,
      );
      const replaceBody = equivalent === null ? bodyChanged : !equivalent;
      const targetSelection =
        normalized === null ? selection : normalized.selection;
      const applySelection =
        replaceBody ||
        (equivalent
          ? options.applySelectionIfEquivalent
          : options.applySelection);
      if (replaceBody || options.resetHistory)
        bumpComposerDraftGeneration(editor);
      if (applySelection) caretPlacedRef.current = true;
      let applied = false;
      withEditorGuard(projectingContentRef, () =>
        withEditorGuard(applyingContentRef, () => {
          const chain = editor.chain().command(({ tr }) => {
            tr.setMeta("addToHistory", false);
            tr.setMeta("preventUpdate", true);
            if (!replaceBody) {
              tr.setMeta(skipTrailingNodeMeta, true);
              if (applySelection && targetSelection === null)
                tr.setSelection(Selection.atEnd(tr.doc));
            }
            return true;
          });
          if (replaceBody && normalized !== null)
            chain.setContent(normalized.content, { emitUpdate: false });
          if (
            applySelection &&
            targetSelection !== null &&
            (replaceBody ||
              !options.resetHistory ||
              editor.state.selection.from !== targetSelection.from ||
              editor.state.selection.to !== targetSelection.to)
          ) {
            chain.setTextSelection(targetSelection);
          }
          applied = chain.run();
          if (
            applied &&
            replaceBody &&
            applySelection &&
            targetSelection === null
          )
            placeHostCaretAtEnd(editor);
          if (applied && options.resetHistory) {
            const {
              doc,
              selection: appliedSelection,
              plugins,
              storedMarks,
            } = editor.state;
            editor.view.updateState(
              EditorState.create({
                doc,
                selection: appliedSelection,
                plugins,
                storedMarks,
              }),
            );
          }
        }),
      );
      return applied;
    },
    [editor],
  );

  const resetContent = useCallback(
    (
      content: JsonContent,
      selection: { readonly from: number; readonly to: number } | null,
    ) => {
      if (editor === null || editor.isDestroyed) return;
      withEditorGuard(projectingContentRef, () => {
        applyContent(content, selection, false);
        // A fresh state over the same plugins: their states, the history's
        // undo and redo stacks included, start from this document.
        const { doc, selection: applied, plugins } = editor.state;
        editor.view.updateState(
          EditorState.create({ doc, selection: applied, plugins }),
        );
      });
    },
    [applyContent, editor],
  );

  const insertImageAttachments = useCallback(
    (attrs: ReadonlyArray<ImageAttachmentAttrs>, at: ImageAttachmentPlace) => {
      if (editor === null || editor.isDestroyed) return;
      if (at === "end") {
        authorComposerCommand(editor, () =>
          appendImageAttachmentsCommand(editor, attrs),
        );
        return;
      }
      focusBeforeDroppedEdit(editor);
      authorComposerCommand(editor, () =>
        insertImageAttachmentsCommand(
          editor,
          attrs,
          stabilizeImageAttachmentCaret,
        ),
      );
    },
    [editor, stabilizeImageAttachmentCaret],
  );

  const insertMentionAttachment = useCallback(
    (mention: MentionAttachment, where: "caret" | "end"): boolean => {
      if (editor === null || editor.isDestroyed) return false;
      // At the end: a chip another chat left, added without moving the focus,
      // which its taker decides.
      if (where === "end")
        return appendMentionAttachmentCommand(editor, mention);
      focusBeforeDroppedEdit(editor);
      return authorComposerCommand(editor, () =>
        insertMentionAttachmentCommand(editor, mention),
      );
    },
    [editor],
  );

  const beginPathInsertion = useCallback((): PathInsertionCommit | null => {
    if (editor === null || editor.isDestroyed) return null;
    const generation = composerDraftGeneration(editor);
    let position = editor.state.selection.to;
    const onTransaction = ({
      transaction,
      appendedTransactions,
    }: ComposerTransactionEvent): void => {
      [transaction, ...appendedTransactions].forEach((tr) => {
        position = tr.mapping.map(position, -1);
      });
    };
    const unsubscribeFromTransactions = subscribeToComposerTransactions(
      editor,
      onTransaction,
    );
    let settled = false;
    return (paths): boolean => {
      if (settled) return false;
      settled = true;
      unsubscribeFromTransactions();
      if (editor.isDestroyed || composerDraftGeneration(editor) !== generation)
        return false;
      if (paths.length > 0) {
        focusBeforeDroppedEdit(editor);
        authorComposerCommand(editor, () =>
          insertPathSpansCommand(editor, { paths, position }),
        );
        editor.commands.focus();
      }
      return true;
    };
  }, [editor]);

  const removeImageAttachmentById = useCallback(
    (id: string) => {
      if (editor === null || editor.isDestroyed) return;
      applyComposerAttachmentResult(editor, () =>
        editor.commands.removeImageAttachmentById(id),
      );
    },
    [editor],
  );

  const changeAttachments = useCallback(
    (content: JsonContent) => {
      if (editor === null || editor.isDestroyed) return;
      applyComposerAttachmentResult(editor, () =>
        editor.commands.command(({ tr }) => {
          // As the editor would hold it: a stored draft can have a picture
          // outside any paragraph.
          const empty = EditorState.create({ schema: editor.schema });
          const { doc: next } = empty.tr.replaceWith(
            0,
            empty.doc.content.size,
            editor.schema.nodeFromJSON(normalizeComposerContent(content))
              .content,
          );
          changeAttachedNodes(tr, next);
          return true;
        }),
      );
    },
    [editor],
  );

  const insertFileAttachment = useCallback(
    (attrs: ComposerFileAttachmentAttrs): boolean => {
      if (editor === null || editor.isDestroyed) return false;
      focusBeforeDroppedEdit(editor);
      return authorComposerCommand(editor, () =>
        editor.chain().focus().insertFileAttachment(attrs).run(),
      );
    },
    [editor],
  );

  const settleFileAttachment = useCallback(
    (id: string, settlement: FileNodeSettlement): boolean => {
      if (editor === null || editor.isDestroyed) return false;
      return applyComposerAttachmentResult(editor, () =>
        editor.commands.settleFileAttachmentById(id, settlement),
      );
    },
    [editor],
  );

  const rewriteImageAttachmentHashById = useCallback(
    (id: string, rewrite: ImageAttachmentRewrite): boolean => {
      if (editor === null || editor.isDestroyed) return false;
      return applyComposerAttachmentResult(editor, () =>
        editor.commands.rewriteImageAttachmentHashById(id, rewrite),
      );
    },
    [editor],
  );

  const insertDictatedText = useCallback(
    (text: string) => {
      if (editor === null || editor.isDestroyed) return;
      const trimmed = text.trim();
      if (trimmed.length === 0) return;
      // A trailing space keeps consecutive segments from running together.
      // Insert as a ProseMirror text node (not a string): `insertContent` parses
      // a string as editor content, so a transcript containing `<…>` would be
      // interpreted as markup - a text node is always inserted verbatim.
      const node = { type: "text", text: `${trimmed} ` };
      noteWritten(editor.view.dom);
      if (editor.isFocused) {
        // Editor has the caret: insert there so segments append in order.
        authorComposerCommand(editor, () =>
          editor.chain().focus().insertContent(node).run(),
        );
      } else {
        // Keyboard dictation controls can own focus while this composer stays
        // active. The dictated insert is still the person's input.
        onUserInputRef.current?.(editor.isEmpty);
        // Don't steal focus (e.g. user clicked Stop/another field, or a mid-
        // utterance auto-commit landed) - append at the end of the last text
        // block. Inserting at `doc.content.size` lands *after* the final
        // paragraph, so ProseMirror wraps the text in a fresh paragraph and an
        // empty composer gains a leading blank line before the first segment.
        // `Selection.atEnd` resolves inside the last textblock, appending
        // cleanly with no spurious newline.
        const endPos = Selection.atEnd(editor.state.doc).to;
        authorComposerCommand(editor, () =>
          editor.chain().insertContentAt(endPos, node).run(),
        );
      }
    },
    [editor],
  );

  const insertPlainText = useCallback(
    (text: string) => {
      if (editor === null || editor.isDestroyed || text.length === 0) return;
      authorComposerCommand(editor, () =>
        editor
          .chain()
          .focus()
          .command(({ tr, state }) => {
            if (tr.selection.$from.parent.type.spec.code === true) {
              tr.insertText(text);
              return true;
            }
            const lines = text.split(/\r\n?|\n/);
            const paragraphs = lines.map((line) =>
              state.schema.nodes.paragraph.create(
                null,
                line === "" ? null : state.schema.text(line),
              ),
            );
            tr.replaceSelection(new Slice(Fragment.from(paragraphs), 1, 1));
            tr.scrollIntoView();
            return true;
          })
          .run(),
      );
    },
    [editor],
  );

  const dismissActiveSuggestion = useCallback((): boolean => {
    if (editor === null || editor.isDestroyed) return false;
    // The store's `open` flips with the suggestion plugin's active state (the
    // render's onStart/onExit drive it), so this gates on a picker actually
    // showing. Dispatch the suggestion-exit meta to every plugin key; the
    // active one transitions to "stopped" - clearing its range/decoration and
    // firing onExit, which closes the menu - and the inactive ones ignore it.
    if (!pickerStore.getState().open) return false;
    editor.view.dispatch(
      editor.state.tr
        .setMeta(mentionSuggestionPluginKey, { exit: true })
        .setMeta(slashSuggestionPluginKey, { exit: true })
        .setMeta(skillSuggestionPluginKey, { exit: true }),
    );
    return true;
  }, [editor, pickerStore]);

  const getEditorIncarnation = useCallback(
    (): ComposerEditorIncarnation | null =>
      editor === null ? null : incarnationForEditor(editor),
    [editor],
  );

  useImperativeHandle(
    ref,
    () => ({
      isReady,
      getEditorIncarnation,
      focus,
      focusAtEnd,
      hasFocus,
      getJSON,
      isEmpty,
      clear,
      draftGeneration,
      setContent,
      syncContent,
      projectHostDraft,
      resetContent,
      insertImageAttachments,
      insertMentionAttachment,
      beginPathInsertion,
      removeImageAttachmentById,
      changeAttachments,
      insertFileAttachment,
      settleFileAttachment,
      rewriteImageAttachmentHashById,
      insertDictatedText,
      insertPlainText,
      dismissActiveSuggestion,
    }),
    [
      beginPathInsertion,
      changeAttachments,
      clear,
      dismissActiveSuggestion,
      draftGeneration,
      focus,
      focusAtEnd,
      getEditorIncarnation,
      hasFocus,
      getJSON,
      insertImageAttachments,
      insertMentionAttachment,
      insertDictatedText,
      insertPlainText,
      insertFileAttachment,
      isEmpty,
      isReady,
      removeImageAttachmentById,
      projectHostDraft,
      resetContent,
      rewriteImageAttachmentHashById,
      setContent,
      settleFileAttachment,
      syncContent,
    ],
  );

  // The first layout must deliver before the parent measures the box, but
  // after the draft bridge can apply a replacement through this handle.
  useLayoutEffect(() => {
    if (preparing) deliverStartupText();
  }, [preparing, deliverStartupText]);

  if (editor === null) return null;

  return (
    <>
      <SkillReviewCard editor={editor} disabled={disabled} />
      <EditorContent
        editor={editor}
        className="relative flex-1"
        onPaste={onPaste}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      />
    </>
  );
}

// Keep try/finally outside the component: React Compiler cannot lower it yet.
function withEditorGuard(ref: { current: boolean }, apply: () => void): void {
  const previous = ref.current;
  ref.current = true;
  try {
    apply();
  } finally {
    ref.current = previous;
  }
}

function editorAttributes(
  placeholder: string,
  accessibleName: string,
  className: string | undefined,
): Record<string, string> {
  return {
    class: cn(
      "block max-h-[min(50vh,15rem)] min-h-10 w-full overflow-y-auto scroll-py-3 whitespace-pre-wrap wrap-break-word bg-transparent text-ui leading-relaxed text-foreground focus:outline-none",
      className,
    ),
    "data-testid": "composer-editor",
    "data-composer-editor": "",
    "aria-label": accessibleName,
    "aria-placeholder": placeholder,
    role: "textbox",
    "aria-multiline": "true",
    // Explicit opt-in to native spell-check. Without this attribute,
    // some ProseMirror/TipTap defaults render `spellcheck="false"` on
    // the contenteditable, which suppresses Chromium's red underline +
    // the desktop shell's right-click suggestions menu.
    spellcheck: "true",
  };
}

export const ComposerPromptEditor = memo(ComposerPromptEditorImpl);
