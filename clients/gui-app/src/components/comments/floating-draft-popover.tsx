import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";
import { artifactCollaborationRebindKey } from "@/editor-core/artifact-collaboration-rebind";
import { registerCollaborationAnchor } from "@/editor-core/translate-collaboration-anchor";
import { useEditorOverlayAttachment } from "@/editor-core/editor-overlay-scope";
import { EditorOverlayPortal } from "@/editor-core/editor-overlay-portal";
import {
  bindCommentOrigin,
  captureCommentOrigin,
} from "@/lib/comments/comment-write-origin";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";
import type { EditorView } from "@tiptap/pm/view";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
} from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { type MarkdownArtifactKind } from "@traycer/protocol/common/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  draftRangeTextMatches,
  remapDraftAnchor,
  type DraftAnchor,
} from "@/lib/comments/draft-body-projection";
import {
  usePaneFocused,
  usePanePortalContainer,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  commentDraftEditorIdentity,
  useCommentThreadsStore,
  type DraftRange,
  useDraftRange,
} from "@/stores/comments/comment-threads-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import type { HostRpcRegistry } from "@/lib/host";
import { useCreateCommentThreadForClient } from "@/hooks/comments/use-comment-thread-mutations";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import { DraftTargetLine } from "./draft-target-line";
import { useNewCommentBoxPlace } from "./new-comment-box-place";
import {
  CommentComposer,
  type CommentComposerHandle,
} from "./comment-composer";

function permitsSubmit(allowed: boolean, canSubmit: () => boolean): boolean {
  return allowed && canSubmit();
}

const EMPTY_DRAFT_COMPOSER = { content: null, dirty: false, pending: false };

function draftBelongsToEditor(draft: DraftRange, editor: Editor): boolean {
  return (
    !draft.lostAnchor &&
    !editor.isDestroyed &&
    (draft.bodyEditor === undefined ||
      draft.bodyEditor === commentDraftEditorIdentity(editor))
  );
}

function afterMapping(
  draft: DraftRange,
  mapped: DraftAnchor | null,
): DraftRange | null {
  if (mapped !== null) return { ...draft, ...mapped };
  return draft.composer?.dirty ? { ...draft, lostAnchor: true } : null;
}

function updateDraftComposer(
  epicId: string,
  draftId: string,
  patch: Partial<NonNullable<DraftRange["composer"]>>,
): void {
  const store = useCommentThreadsStore.getState();
  const draft = store.draftByEpicId[epicId];
  if (draft?.draftId !== draftId) return;
  store.updateDraft(epicId, draftId, {
    composer: { ...(draft.composer ?? EMPTY_DRAFT_COMPOSER), ...patch },
  });
}

function draftSubmission<T>(
  draft: DraftRange,
  request: T,
): T | NonNullable<NonNullable<DraftRange["composer"]>["submission"]> {
  return draft.composer?.submission ?? request;
}

const submissionsWithFixedOrigin = new WeakSet<object>();

/** An unsent submission keeps its write key and can bind to a new press. */
function bindFloatingCommentPress(
  submission: { readonly epicId: string },
  session: OpenEpicStoreHandle | null,
): void {
  if (submissionsWithFixedOrigin.has(submission)) return;
  const { epicId } = submission;
  bindCommentOrigin(
    submission,
    captureCommentOrigin(session ?? getOpenEpicRegistry().peek(epicId), epicId),
  );
}

function keepOriginUnlessUnsent(submission: object, error: unknown): never {
  // A later unsent refusal cannot settle an earlier attempt that may have run.
  if (
    !(error instanceof HostRpcError) ||
    hostWriteFailureOutcome(error, null) !== "not-sent"
  )
    submissionsWithFixedOrigin.add(submission);
  throw error;
}

export interface FloatingDraftPopoverProps {
  readonly epicId: string;
  /** The published task session's client, also used by the thread list. */
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly artifactType: MarkdownArtifactKind;
  readonly artifactId: string;
  readonly tileId: string;
  /** Tiptap editor backing the active tile. The popover anchors to its
   *  selection coords and writes the `threadAnchor` mark on submit. */
  readonly editor: Editor;
  /** Triggered after the host ack so the parent can swap its sidebar to
   *  comments view + focus the freshly-created thread. */
  readonly onCreated: (threadId: string) => void;
  readonly canUseServer: boolean;
  readonly canSubmit: () => boolean;
}

/**
 * Selection-anchored floating draft surface.
 *
 * Lifecycle is store-driven: when `useDraftRange(epicId)` returns a non-null
 * range the popover renders, hosts a `<CommentComposer>`, and on submit fires
 * `epic.createCommentThread`. After the host ack we paint the
 * `threadAnchor` mark over the saved range, clear the draft, and bubble the
 * new threadId up so the sidebar can switch into comments view.
 *
 * Positioning uses `@floating-ui/dom`'s virtual reference pattern: the
 * editor's `coordsAtPos` produces the bounding rect, and `autoUpdate` keeps
 * the popover pinned while the user types or scrolls. Pointer-down on the
 * editor outside the saved range cancels the draft (with a confirm prompt
 * if the composer has content).
 */
export function FloatingDraftPopover(props: FloatingDraftPopoverProps) {
  const {
    epicId,
    hostClient,
    artifactType,
    artifactId,
    tileId,
    editor,
    onCreated,
    canUseServer,
    canSubmit,
  } = props;

  const draft = useDraftRange(epicId);
  const [anchorKey] = useState(() => Symbol());
  const ownedDraft =
    draft !== null && draft.tileId === tileId && draft.artifactId === artifactId
      ? draft
      : null;
  const setDraft = useCommentThreadsStore((s) => s.setDraft);
  const createThread = useCreateCommentThreadForClient(hostClient);
  const session = useMaybeOpenEpicHandle();
  const lastSelection = useRef<DOMRect | null>(null);
  const floatingRef = useRef<HTMLDialogElement | null>(null);
  const composer = useRef<CommentComposerHandle | null>(null);
  const attachment = useEditorOverlayAttachment(editor);
  // This component retains the text when the portal unmounts. Keep its park
  // veto in place for the lifetime of that text.
  useEpicDraftGuard(epicId, ownedDraft?.composer?.dirty === true);
  // Render into the pane's portal host so this kept-mounted composer (its typed
  // draft survives focus changes) is hidden with the pane instead of covering a
  // focused split partner. `null` outside a pane falls back to `document.body`.
  const paneContainer = usePanePortalContainer();
  // The kept-mounted draft stays MOUNTED while its pane is a background split
  // member, so its global (window, capture-phase) Escape listener must be gated
  // on pane focus — otherwise Escape typed in the focused partner would dismiss
  // this hidden draft.
  const paneFocused = usePaneFocused();
  const insets = useSafeAreaCollisionPadding();

  const docked = use(TileDockContext) !== null;
  // Under a phone's page the bar for selected words would come back as the box
  // goes, over words that no longer look selected.
  const endSelection = useCallback(() => {
    if (docked) editor.commands.setTextSelection(editor.state.selection.to);
  }, [docked, editor]);
  const dismiss = useCallback(
    (force: boolean) => {
      const current = useCommentThreadsStore.getState().draftByEpicId[epicId];
      if (!force && current?.composer?.dirty === true) {
        const confirmed = window.confirm(
          "Discard this comment draft? Unsaved text will be lost.",
        );
        if (!confirmed) return;
      }
      setDraft(epicId, null);
      endSelection();
    },
    [endSelection, epicId, setDraft],
  );
  const draftActive = ownedDraft !== null;
  const askToDiscard = (): void => {
    // A comment being saved is no longer the reader's to discard. One that
    // cannot be sent, as while the connection is lost, still is.
    if (ownedDraft?.composer?.pending !== true) dismiss(false);
  };
  const box = useNewCommentBoxPlace({
    draft: ownedDraft,
    floating: {
      container: paneContainer ?? document.body,
      className:
        "absolute top-0 left-0 z-50 m-0 w-[min(90vw,22rem)] rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg outline-none",
    },
    bringIntoView: () => {
      attachment?.read((view) =>
        view.dom
          .querySelector(".thread-anchor-draft")
          ?.scrollIntoView({ block: "nearest" }),
      );
    },
    onBack: askToDiscard,
    onCreated,
  });
  const { onPosted } = box;
  const handleDocumentKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!canUseServer || !canSubmit()) return;
    // Behind the phone's navigation drawer the box is inert, and an Escape is
    // the drawer's.
    if (floatingRef.current?.closest("[inert]")) return;
    if (
      event.key === "Escape" &&
      attachment?.read(() => floatingRef.current?.open) === true
    ) {
      event.preventDefault();
      dismiss(false);
    }
  });

  // Pin the dialog to a live selection range on its owning attachment.
  useLayoutEffect(() => {
    const floating = floatingRef.current;
    if (floating === null || ownedDraft === null || attachment === null) return;
    const contextElement = attachment.read((view) => view.dom);
    if (contextElement === null) return;
    if (docked) {
      floating.open = true;
      return;
    }
    const virtualReference = {
      contextElement,
      getBoundingClientRect: () => {
        if (!ownedDraft.lostAnchor) {
          lastSelection.current = attachment.read((view) =>
            coordsRectFor(view, ownedDraft.from, ownedDraft.to),
          );
        }
        return lastSelection.current ?? contextElement.getBoundingClientRect();
      },
    };
    let active = true;
    let positioning = 0;
    const reposition = () => {
      const attempt = ++positioning;
      if (!active || attachment.read(() => true) !== true) return;
      floating.open = true;
      void computePosition(virtualReference, floating, {
        placement: "bottom-start",
        // A selection taller than the pane has room neither below nor above
        // it, so the box moves over the selection rather than out of view,
        // clear of the device insets.
        middleware: [
          offset(8),
          flip(),
          shift({
            crossAxis: true,
            padding: {
              top: insets.top + 8,
              right: insets.right + 8,
              bottom: insets.bottom + 8,
              left: insets.left + 8,
            },
          }),
        ],
      })
        .then(({ x, y }) => {
          if (
            !active ||
            attempt !== positioning ||
            attachment.read(() => true) !== true
          )
            return;
          floating.style.visibility = "visible";
          floating.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        })
        .catch(() => undefined);
    };
    reposition();
    const stopAutoUpdate = autoUpdate(virtualReference, floating, reposition);
    return () => {
      active = false;
      stopAutoUpdate();
    };
    // `paneContainer` is a dependency: when the portal host settles (initially
    // null → the pane container), createPortal remounts the floating node, so
    // the positioning effect must re-run to bind `autoUpdate` to the live node
    // instead of the detached first-mount node.
  }, [attachment, ownedDraft, docked, paneContainer, insets]);

  // A phone's box is open under the text rather than over it, so a tap on the
  // text would put the caret there and send the next keys into the document.
  // It asks about the draft instead, as a tap on a page's element does.
  const handleDocumentPress = useEffectEvent((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    askToDiscard();
  });
  // A kept draft takes the rest of the tap too, or its click would still open
  // the link or the thread under it.
  const handleDocumentClick = useEffectEvent((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  });
  useEffect(() => {
    if (!draftActive || !docked || attachment === null) return;
    // The margin around the text takes the caret too.
    const body = attachment.read(
      (view) =>
        view.dom.closest<HTMLElement>("[data-artifact-body-scroll]") ??
        view.dom,
    );
    if (body === null) return;
    body.addEventListener("mousedown", handleDocumentPress, true);
    body.addEventListener("click", handleDocumentClick, true);
    return () => {
      body.removeEventListener("mousedown", handleDocumentPress, true);
      body.removeEventListener("click", handleDocumentClick, true);
    };
  }, [attachment, draftActive, docked]);

  // Esc cancels (with dirty-confirm) at the document level so the editor
  // doesn't have to forward keystrokes. The Tiptap editor's own Escape
  // handler already lets unhandled keys bubble.
  useEffect(() => {
    if (!draftActive || !paneFocused || attachment === null) return;
    window.addEventListener("keydown", handleDocumentKeyDown, {
      capture: true,
    });
    return () => {
      window.removeEventListener("keydown", handleDocumentKeyDown, {
        capture: true,
      });
    };
  }, [attachment, draftActive, paneFocused]);

  // The range belongs to the draft independently of the editor selection.
  // Collaborative projections resolve its Yjs endpoints; local edits use
  // normal ProseMirror mapping and refresh those endpoints.
  useLayoutEffect(() => {
    if (!draftActive) return;
    const unregisterAnchor = registerCollaborationAnchor(
      editor,
      anchorKey,
      () => {
        const current = useCommentThreadsStore.getState().draftByEpicId[epicId];
        if (
          current === null ||
          current.lostAnchor ||
          current.tileId !== tileId ||
          current.artifactId !== artifactId
        )
          return null;
        return { range: current, relative: current.bodyRelativeRange };
      },
    );
    const handleTransaction = ({
      transaction,
      appendedTransactions,
    }: {
      transaction: Transaction;
      appendedTransactions?: readonly Transaction[];
    }) => {
      const rebinding =
        transaction.getMeta(artifactCollaborationRebindKey) !== undefined;
      if (!transaction.docChanged && !rebinding) return;
      const current =
        useCommentThreadsStore.getState().draftByEpicId[epicId] ?? null;
      if (
        current === null ||
        current.tileId !== tileId ||
        current.artifactId !== artifactId ||
        !draftBelongsToEditor(current, editor)
      )
        return;
      // The view can bind its successor before the draft is re-anchored to
      // that document. Transactions from the successor cannot map old Yjs
      // positions and must not retire the still-owned composer.
      const binding = editorYjsBinding(editor);
      if (!rebinding && binding !== null && binding.doc !== current.bodyDoc)
        return;
      const mapped = remapDraftAnchor(editor, current, transaction, {
        anchorKey,
        appendedTransactions: appendedTransactions ?? [],
      });
      // A deleted anchor cannot move to the new body, but its unsent text
      // remains available for the ordinary restore path.
      if (rebinding && mapped === null) return;
      if (mapped !== current) setDraft(epicId, afterMapping(current, mapped));
    };
    editor.on("transaction", handleTransaction);
    return () => {
      editor.off("transaction", handleTransaction);
      unregisterAnchor();
    };
  }, [anchorKey, draftActive, editor, epicId, setDraft, tileId, artifactId]);

  const showPosted = useCallback(
    (threadId: string) => {
      endSelection();
      onPosted(threadId);
    },
    [endSelection, onPosted],
  );
  const handleSubmit = useCallback(
    async (content: JsonContent) => {
      const current = useCommentThreadsStore.getState().draftByEpicId[epicId];
      if (
        !permitsSubmit(canUseServer, canSubmit) ||
        ownedDraft === null ||
        current?.draftId !== ownedDraft.draftId ||
        current.composer?.pending === true ||
        !draftBelongsToEditor(current, editor)
      )
        return;

      if (!draftRangeTextMatches(editor.state.doc, current)) {
        setDraft(epicId, { ...current, lostAnchor: true });
        return;
      }

      // An admitted create settles on its original host. Its ACK may attach a
      // mark only to the binding that owned the submitted positions.
      const binding = editorYjsBinding(editor);
      // Track the submitted anchor until acknowledgement, even after UI teardown.
      const submitted: { anchor: DraftAnchor | null; bindingChanged: boolean } =
        {
          anchor: current,
          bindingChanged: false,
        };
      const mapSubmittedRange = ({
        transaction,
      }: {
        transaction: Transaction;
      }) => {
        if (
          transaction.getMeta(artifactCollaborationRebindKey) !== undefined ||
          editorYjsBinding(editor) !== binding
        ) {
          submitted.bindingChanged = true;
        }
        if (submitted.anchor !== null) {
          submitted.anchor = remapDraftAnchor(
            editor,
            submitted.anchor,
            transaction,
            { anchorKey: undefined, appendedTransactions: [] },
          );
        }
      };
      editor.on("transaction", mapSubmittedRange);
      updateDraftComposer(epicId, current.draftId, { pending: true });
      // Anchor attachment belongs to this save's result. Per-call `mutate`
      // callbacks can be dropped when the observer switches or unmounts.
      const submission = draftSubmission(current, {
        epicId,
        artifactType,
        artifactId,
        content,
        quotedText: current.quotedText,
      });
      bindFloatingCommentPress(submission, session);
      updateDraftComposer(epicId, current.draftId, { submission });
      const data = await createThread
        .mutateAsync(submission)
        .catch((error: unknown) => keepOriginUnlessUnsent(submission, error))
        .finally(() => {
          editor.off("transaction", mapSubmittedRange);
          updateDraftComposer(epicId, current.draftId, { pending: false });
        });
      // The thread is saved even if decorating the document fails. Retiring
      // this draft first prevents an attachment failure from offering a retry
      // that would create another thread.
      const currentDraft =
        useCommentThreadsStore.getState().draftByEpicId[epicId];
      if (currentDraft?.draftId === current.draftId) setDraft(epicId, null);
      if (editor.isDestroyed) return;
      if (
        !submitted.bindingChanged &&
        editorYjsBinding(editor) === binding &&
        submitted.anchor !== null &&
        draftRangeTextMatches(editor.state.doc, submitted.anchor)
      ) {
        applyThreadAnchorMark(
          editor,
          submitted.anchor.from,
          submitted.anchor.to,
          data.threadId,
        );
      }
      showPosted(data.threadId);
    },
    [
      ownedDraft,
      canUseServer,
      canSubmit,
      createThread,
      session,
      epicId,
      artifactType,
      artifactId,
      editor,
      setDraft,
      showPosted,
    ],
  );

  if (ownedDraft === null) return null;
  if (typeof document === "undefined") return null;

  return (
    <EditorOverlayPortal editor={editor} container={box.container}>
      <dialog
        ref={floatingRef}
        inert={!canUseServer}
        aria-label="New comment"
        data-slot="floating-draft-popover"
        className={box.className}
        // A press on a part of the box that is no control, such as its edge,
        // focuses the box itself, where typing goes nowhere.
        onFocus={(event) => {
          if (event.target === event.currentTarget) composer.current?.focus();
        }}
      >
        {/* A picture can be commented on too, and has no words. */}
        {ownedDraft.lostAnchor ? (
          <p role="status" className="mb-2 text-ui-xs text-muted-foreground">
            The selected words changed. Copy your comment and select the words
            again.
            {ownedDraft.quotedText.trim() !== "" && (
              <span className="block truncate">{`"${ownedDraft.quotedText}"`}</span>
            )}
          </p>
        ) : (
          ownedDraft.quotedText.trim() !== "" && (
            <DraftTargetLine label={`"${ownedDraft.quotedText}"`} />
          )
        )}
        <CommentComposer
          key={ownedDraft.draftId}
          ref={composer}
          epicId={epicId}
          hostClient={hostClient}
          initialContent={null}
          sharedDraft={{
            ...(ownedDraft.composer ?? EMPTY_DRAFT_COMPOSER),
            onChange: (content, empty) => {
              updateDraftComposer(epicId, ownedDraft.draftId, {
                content: empty ? null : content,
                dirty: !empty,
                submission: undefined,
              });
            },
          }}
          placeholder="Start a thread…"
          focusOnMount
          submitLabel="Comment"
          submitBlocked={ownedDraft.lostAnchor === true}
          isPending={ownedDraft.composer?.pending === true}
          onSubmit={handleSubmit}
          onCancel={() => {
            if (canSubmit()) dismiss(false);
          }}
          interactionBlocked={!canUseServer}
          canInteract={canSubmit}
          leadingActions={null}
          className={undefined}
        />
      </dialog>
    </EditorOverlayPortal>
  );
}

/**
 * Compute a screen-space DOMRect spanning the editor's `from`→`to` range so
 * Floating UI can anchor against the live selection without a real DOM ref.
 * Falls back to the editor wrapper's box if the positions aren't currently
 * paintable (e.g. the range was destroyed by a remote edit).
 */
function coordsRectFor(view: EditorView, from: number, to: number): DOMRect {
  if (view.isDestroyed) return new DOMRect();
  try {
    const start = view.coordsAtPos(from);
    const end = view.coordsAtPos(to);
    const left = Math.min(start.left, end.left);
    const right = Math.max(start.right, end.right);
    const top = Math.min(start.top, end.top);
    const bottom = Math.max(start.bottom, end.bottom);
    return new DOMRect(left, top, right - left, bottom - top);
  } catch {
    const fallback = view.dom.getBoundingClientRect();
    return fallback;
  }
}

function applyThreadAnchorMark(
  editor: Editor,
  from: number,
  to: number,
  threadId: string,
): void {
  if (from >= to) return;
  const markType = editor.schema.marks.threadAnchor;
  const tr = editor.state.tr.addMark(from, to, markType.create({ threadId }));
  editor.view.dispatch(tr);
}
