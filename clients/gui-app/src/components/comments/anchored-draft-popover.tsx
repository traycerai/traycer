import { FrameCommentPortalContext } from "./frame-comment-surface-context";
import { COMMENT_OPENER_ATTRIBUTE } from "@/lib/comments/comment-opener";
import type { ElementStamper } from "@/lib/comments/element-stamp";
import { savePendingComment } from "@/lib/comments/pending-comment-sender";
import {
  bindCommentOrigin,
  captureCommentOrigin,
  commentOriginStands,
  type CommentWriteOrigin,
} from "@/lib/comments/comment-write-origin";
import {
  SAVE_COMMENT_FAILED,
  GO_BACK_TO_ELEMENT,
  SELECT_AGAIN,
} from "@/lib/comments/pending-comment-text";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { PENDING_COMMENT_REFUSALS } from "@/stores/comments/pending-comment-store";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { allowsHostUpdateGuidance } from "@/lib/host/version-skew-copy";
import {
  HostMethodVersionUnsatisfiedError,
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostOfFailedCall } from "@traycer-clients/shared/host-transport/host-failure-peer";
import {
  holdTranscriptRow,
  transcriptRowKeyOf,
} from "@/lib/sandbox/overlay-owner";
import { NEEDS_NEW_PICK } from "@/components/canvas-artifact/artboard-edit-refusals";
import { useCanvasSelectionStore } from "@/components/canvas-artifact/canvas-selection-store";
import { appLogger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import type { CommentAnchor } from "@traycer/protocol/host/epic/unary-schemas";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  usePaneFocused,
  usePanePortalContainer,
} from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  useCreateCommentThreadForClient,
  type CreateCommentThreadVariables,
} from "@/hooks/comments/use-comment-thread-mutations";
import {
  commentTargetStands,
  useCommentTargetStands,
  type CommentWriteTarget,
} from "@/hooks/comments/use-comment-target-stands";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useArtboardEdit } from "@/components/canvas-artifact/use-artboard-edit";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { isRelayedGuestFramePress } from "@/lib/guest-frame-press-relay";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import { takesEscape } from "@/stores/active-tile-owner";
import {
  mayEndDraft,
  registerOpenDraftBox,
  tileWithDraftToLose,
  ownsAnchoredDraft,
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
  type AnchoredDraftOwner,
} from "@/stores/comments/anchored-draft-store";
import {
  CommentComposer,
  type CommentComposerHandle,
} from "./comment-composer";
import {
  AnchoredDraftSendToChatSlot,
  type AnchoredDraftSendToChatSurface,
} from "./anchored-draft-send-to-chat";
import { isAtElement, type CommentedSurface } from "./commented-surface";
import { DraftTarget } from "./draft-target-line";
import { useNewCommentBoxPlace } from "./new-comment-box-place";
import { useBoxBesideSpot } from "./use-box-beside-spot";
import { useKeyboardOnReturn } from "./use-keyboard-on-return";

export interface AnchoredDraftTidInsertion {
  readonly boardPath: string;
  readonly marker: number;
  readonly tagName: string;
  readonly tid: string;
  readonly sha256Before: string;
  readonly sha256After: string;
  /** The insertion's splices, for shifting the live document's markers. */
  readonly splices: readonly {
    readonly start: number;
    readonly end: number;
    readonly replacement: string;
  }[];
}

/**
 * A comment started anywhere in the task, this view included, would replace
 * this draft, and neither a pick inside a page nor a draft out of sight meets a
 * press outside the box: it answers through `dismiss`, which asks before
 * dropping typed text. One that keeps the draft hands the keyboard back
 * through `focus`.
 */
function useOpenDraftBox(
  epicId: string,
  draft: AnchoredCommentDraft | null,
  box: { readonly dismiss: () => boolean; readonly focus: () => void },
): void {
  const discard = useEffectEvent((): boolean => box.dismiss());
  const focus = useEffectEvent((): void => box.focus());
  const draftId = draft?.draftId ?? null;
  useEffect(() => {
    if (draftId === null) return;
    return registerOpenDraftBox(epicId, {
      draftId,
      discard: () => discard(),
      focus: () => focus(),
    });
  }, [epicId, draftId]);
}

const CONNECTION_CHANGED =
  "The connection changed before the comment was saved. Try again.";

function preparedCommentIsCurrent(
  epicId: string,
  draft: AnchoredCommentDraft,
): boolean {
  const current = useAnchoredDraftStore.getState().byEpicId[epicId];
  return (
    current?.draftId === draft.draftId && current.selection === draft.selection
  );
}

function writeTargetOf(
  epicId: string,
  { artifactId, artifactType }: AnchoredCommentDraft,
): CommentWriteTarget {
  return { epicId, artifactId, artifactType };
}

function useDraftTargetStands(
  epicId: string,
  draft: AnchoredCommentDraft | null,
): boolean {
  return useCommentTargetStands(
    draft === null ? null : writeTargetOf(epicId, draft),
  );
}

/** Read as the draft is sent, which can be before the box draws a withdrawal. */
function draftTargetStands(
  origin: CommentWriteOrigin,
  epicId: string,
  draft: AnchoredCommentDraft,
): boolean {
  return (
    commentOriginStands(origin) &&
    commentTargetStands(
      getOpenEpicRegistry().peek(epicId),
      writeTargetOf(epicId, draft),
    )
  );
}

function captureMarkerFrame(
  { anchor, selection }: AnchoredCommentDraft,
  capture: ((path: string) => () => boolean) | undefined,
): (() => boolean) | undefined {
  if (anchor.kind === "artifact" || anchor.kind === "canvas-point")
    return undefined;
  return anchor.elementId === null && selection !== null
    ? capture?.(selection.boardPath)
    : undefined;
}

/** The sends still unanswered once this one of them has failed. */
function unansweredAfter(
  sent: readonly CreateCommentThreadVariables[],
  failed: CreateCommentThreadVariables,
  error: HostRpcError,
  hostId: string | null,
): readonly CreateCommentThreadVariables[] | undefined {
  const outcome = hostWriteFailureOutcome(error, hostId);
  // Only these prove that nothing is saved, and of them one over the access can
  // come before the key is looked at. Any other says nothing of an earlier try.
  const isAnswered =
    outcome === "refused" &&
    lastingHostRefusal(error) === null &&
    PENDING_COMMENT_REFUSALS.some((code) => code === error.code);
  const others =
    isAnswered || outcome === "unknown"
      ? sent.filter((send) => send !== failed)
      : sent;
  const unanswered = outcome === "unknown" ? [...others, failed] : others;
  return unanswered.length === 0 ? undefined : unanswered;
}

/**
 * Why the open draft could not be sent: a line to show, or a computer or its
 * element, which it needs.
 */
type DraftFailure =
  | { readonly draftId: string; readonly text: string }
  | { readonly draftId: string; readonly computerNeeded: true }
  | { readonly draftId: string; readonly elementNeeded: true };

/**
 * What to do about a comment that found no element to be saved on. Read as the
 * line above the field is, so that the two agree wherever the reader goes.
 */
function useElementNeeded(
  draft: AnchoredCommentDraft,
  surface: CommentedSurface,
): string {
  const isThere = useSyncExternalStore(surface.onMove, () =>
    isAtElement(surface.locate(draft)),
  );
  if (!isThere) return GO_BACK_TO_ELEMENT;
  return draft.elementLost === undefined ? SAVE_COMMENT_FAILED : SELECT_AGAIN;
}

function DraftFailureLine(props: {
  readonly failure: DraftFailure;
  readonly draft: AnchoredCommentDraft;
  readonly surface: CommentedSurface;
}) {
  const { failure, draft, surface } = props;
  const elementNeeded = useElementNeeded(draft, surface);
  if ("computerNeeded" in failure)
    return (
      <div className="mb-2">
        <ComputerNeededState testId="comment-draft-computer-needed" />
      </div>
    );
  return (
    <p role="alert" className="mb-2 text-ui-xs text-destructive">
      {"text" in failure ? failure.text : elementNeeded}
    </p>
  );
}

function isFrameCommentPending(
  draft: AnchoredCommentDraft | null,
  createPending: boolean,
  editPending: boolean,
): boolean {
  return createPending || editPending || draft?.submitting === true;
}

/** Whether the box stays mounted, with what it holds, but out of sight. */
function useBoxConcealed(): boolean {
  // Send to screenshots the app window around the element, and the box sits
  // right beside it. The send in flight lives in the box's footer.
  const capturing = useCanvasSelectionStore((state) => state.capturing);
  // A document's box hangs in the task's pane rather than in its own tab, so
  // another tab brought to the front would leave it over that one.
  const tabSelected = useTabBodySelected();
  return capturing || !tabSelected;
}

export function AnchoredDraftPopover(
  props: AnchoredDraftOwner & {
    readonly epicId: string;
    readonly artifactId: string;
    readonly hostClient: HostClient<HostRpcRegistry> | null;
    /** Whether that is part of the page commented on, in this view of it. */
    readonly isOnPage: (target: Element) => boolean;
    readonly onCreated: (threadId: string) => void;
    /** `yielded` when the box closed for an opener, not by the reader's hand. */
    readonly onClosed: (yielded: boolean) => void;
    readonly anchorElement?: HTMLElement;
    /** The view around the box, which it stays in and travels with. */
    readonly surface: CommentedSurface;
    /** Brings what the draft is on into view above a docked box, where `surface` does not. */
    readonly keepInView?: (draft: AnchoredCommentDraft) => void;
    readonly captureFrameDocument?: (path: string) => () => boolean;
    /** Lets the surface adopt a first comment's tid without reloading the board. */
    readonly onTidInserted?: (
      insertion: AnchoredDraftTidInsertion,
    ) => Promise<void>;
    /**
     * Lets the box send its element and text to a chat instead of posting a
     * thread; `null` on a surface that cannot capture elements.
     */
    readonly sendToChat: AnchoredDraftSendToChatSurface | null;
    /** Puts ids on the page's elements, where comments need them. */
    readonly stamper?: ElementStamper;
  },
) {
  const { epicId, artifactId, hostClient, onCreated, onClosed } = props;
  const draft = useAnchoredDraftStore((state) => {
    const stored = state.byEpicId[epicId];
    return ownsAnchoredDraft(stored, props) && stored.artifactId === artifactId
      ? stored
      : null;
  });
  const currentHostClient = useRef(hostClient);
  useLayoutEffect(() => {
    currentHostClient.current = hostClient;
    return () => {
      currentHostClient.current = null;
    };
  }, [hostClient]);
  const targetStands = useDraftTargetStands(epicId, draft);
  const createThread = useCreateCommentThreadForClient(hostClient);
  const edit = useArtboardEdit(artifactId, null);
  const [failure, setFailure] = useState<DraftFailure | null>(null);
  const [sendingToChat, setSendingToChat] = useState(false);
  const composer = useRef<CommentComposerHandle | null>(null);
  const floatingRef = useRef<HTMLDialogElement | null>(null);
  const paneContainer = usePanePortalContainer();
  const commentContainer = useContext(FrameCommentPortalContext);
  const focused = usePaneFocused();
  const signOutQuestionOpen = useSignOutConfirmStore((state) => state.open);
  const pending = isFrameCommentPending(
    draft,
    createThread.isPending,
    edit.isPending,
  );
  const savingComment = pending && !sendingToChat;
  const close = (yielded: boolean): boolean => {
    if (draft === null || pending) return false;
    if (!mayEndDraft(epicId)) {
      // Kept to be written on: the press that asked, in any pane, took the
      // keyboard with it.
      composer.current?.focus();
      return false;
    }
    useAnchoredDraftStore.getState().clearDraft(epicId, draft.draftId);
    onClosed(yielded);
    return true;
  };
  const dismiss = (): boolean => close(false);
  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    // The box stays open while the reader works elsewhere, and an Escape in
    // another pane, or in a field, is not for it. Its own field answers its
    // own Escape.
    if (
      draft === null ||
      !takesEscape(draft.tileId) ||
      isEditableEventTarget(event.target)
    )
      return;
    event.preventDefault();
    const anchor = props.anchorElement;
    if (dismiss() && anchor?.isConnected) anchor.focus({ preventScroll: true });
  });
  // The Send to list is a Radix menu portalled to the body, so a click in it
  // lands outside the dialog element. It belongs to the box when its trigger
  // does: dismissing on that click would both prompt to discard the draft and
  // break Radix's pointer tracking, which then selects the item twice.
  const insideOwnMenu = (target: Node): boolean => {
    if (!(target instanceof Element)) return false;
    const triggerId = target
      .closest("[data-slot=dropdown-menu-content]")
      ?.getAttribute("aria-labelledby");
    const trigger =
      triggerId === null || triggerId === undefined
        ? null
        : document.getElementById(triggerId);
    return (
      trigger !== null && (floatingRef.current?.contains(trigger) ?? false)
    );
  };
  /**
   * Whether a press outside the box lets go of what the comment is on: one on
   * the page, but not on a button there, such as another comment's pin. The
   * draft keeps its words through any other press, also through one that takes
   * the box off screen, and what closes the box's tile asks for itself
   * (`mayCloseTiles`). A press inside a page being tried out is told here
   * without its button, so it can be a middle or a right one, which asks
   * nothing.
   */
  const letsGoOfPage = (event: PointerEvent): boolean => {
    const [target] = event.composedPath();
    return (
      target instanceof Element &&
      target.closest("button") === null &&
      !isRelayedGuestFramePress(event) &&
      props.isOnPage(target)
    );
  };
  /** The reader was asked at the last press outside, and keeps the draft. */
  const keptAtPress = useRef(false);
  // A press on a control that opens a comment (a frame or canvas taking
  // comments, another view's Comment) is the opener's to ask about: it asks
  // through this box's discard before replacing the draft, and asking here
  // too would put the question twice.
  const outside = useEffectEvent((event: PointerEvent) => {
    keptAtPress.current = false;
    if (
      // The other buttons move the canvas or open a menu, which is no wish to
      // leave the comment.
      event.button !== 0 ||
      !(event.target instanceof Node) ||
      floatingRef.current?.contains(event.target) ||
      insideOwnMenu(event.target) ||
      event
        .composedPath()
        .some(
          (target) =>
            target instanceof Element &&
            (target.getAttribute("data-slot") === "mention-suggestion" ||
              target.hasAttribute(COMMENT_OPENER_ATTRIBUTE)),
        )
    )
      return;
    if (
      !pending &&
      tileWithDraftToLose(epicId) !== null &&
      !letsGoOfPage(event)
    )
      return;
    if (!dismiss()) {
      // While a comment is being saved nothing was asked, so the click acts.
      keptAtPress.current = !pending;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });
  // Stopping the press leaves its click, which would still act on the page. A
  // click from the keyboard or a script has no press, and its `detail` is 0.
  const clickOfPress = useEffectEvent((event: MouseEvent) => {
    if (!keptAtPress.current || event.detail === 0) return;
    keptAtPress.current = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  const hasDraft = draft !== null;
  const box = useNewCommentBoxPlace({
    draft,
    floating: {
      container: commentContainer ?? paneContainer ?? document.body,
      className:
        "group/comment-box fixed top-0 left-0 z-50 m-0 w-[min(90vw,24rem)] max-w-safe-dvw overflow-y-auto rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg outline-none",
    },
    bringIntoView: () => {
      if (draft !== null)
        (props.keepInView ?? props.surface.bringIntoView)(draft);
    },
    onBack: () => void dismiss(),
    onCreated,
  });
  useOpenDraftBox(epicId, draft, {
    dismiss: () => close(true),
    focus: () => composer.current?.focus(),
  });
  useKeyboardOnReturn({
    boxRef: floatingRef,
    draft,
    docked: box.docked,
    focus: () => composer.current?.focus(),
  });
  // The composer below is the only copy of what the reader typed, so a
  // transcript row the draft lives in stays mounted while it is open, raised
  // or not: a list that virtualized the row away would take the text with it.
  useEffect(() => {
    if (!hasDraft) return;
    const row = transcriptRowKeyOf(commentContainer);
    return row === null ? undefined : holdTranscriptRow(row);
  }, [hasDraft, commentContainer]);
  useEffect(() => {
    if (!hasDraft || !focused || signOutQuestionOpen) return;
    window.addEventListener("keydown", keyDown);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("click", clickOfPress, true);
    return () => {
      keptAtPress.current = false;
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("click", clickOfPress, true);
    };
  }, [hasDraft, focused, signOutQuestionOpen]);
  useBoxBesideSpot({
    boxRef: floatingRef,
    draft,
    surface: props.surface,
    place: box,
  });
  const refuseEdit = (
    { draftId }: AnchoredCommentDraft,
    { reason, detail }: { readonly reason: string; readonly detail: string },
  ): void => {
    appLogger.warn("[comments] comment not saved", { artifactId, reason });
    if (!NEEDS_NEW_PICK.has(reason)) {
      setFailure({ draftId, text: detail });
      return;
    }
    useAnchoredDraftStore
      .getState()
      .updateDraft(epicId, draftId, { elementLost: "save" });
    setFailure({ draftId, elementNeeded: true });
  };
  const prepareAnchor = async (
    target: AnchoredCommentDraft,
    isPageCurrent: () => boolean,
  ): Promise<CommentAnchor | null> => {
    const anchor = target.anchor;
    if (anchor.kind === "artifact" || anchor.kind === "canvas-point")
      return anchor;
    if (anchor.elementId !== null)
      return { ...anchor, elementId: anchor.elementId };
    if (target.selection === null || target.selection.element.generated) {
      setFailure({
        draftId: target.draftId,
        text: "Select an element in the page to comment on it.",
      });
      return null;
    }
    // The element needs an id written into its source first. Without a server
    // that can write it, nothing is sent, and the draft stays.
    if (edit.computerNeeded) {
      setFailure({ draftId: target.draftId, computerNeeded: true });
      return null;
    }
    const { selection } = target;
    const insertion = { kind: "insert-tid-only" } as const;
    /** Writes nothing: the server only looks for the element with this id. */
    const findInserted = async (tid: string): Promise<CommentAnchor | null> => {
      const found = await edit.mutateAsync({
        selection: { ...selection, element: { ...selection.element, tid } },
        edit: insertion,
      });
      if (found.ok) return { ...anchor, elementId: tid };
      refuseEdit(target, found);
      return null;
    };
    if (target.insertedId !== undefined) return findInserted(target.insertedId);
    const result = await edit.mutateAsync({
      selection,
      edit: insertion,
    });
    if (!result.ok) {
      refuseEdit(target, result);
      return null;
    }
    if (result.tid === null) {
      refuseEdit(target, { reason: "not-found", detail: SELECT_AGAIN });
      return null;
    }
    // A later press uses this id: the page now differs from the one picked in,
    // so the server would refuse to write another.
    useAnchoredDraftStore
      .getState()
      .updateDraft(epicId, target.draftId, { insertedId: result.tid });
    if (
      props.onTidInserted !== undefined &&
      target.selection.element.marker !== null
    )
      await props.onTidInserted({
        boardPath: target.selection.boardPath,
        marker: target.selection.element.marker,
        tagName: target.selection.element.tagName,
        tid: result.tid,
        sha256Before: target.selection.servedSha256,
        sha256After: result.sha256After,
        splices: result.splices,
      });
    // Traycer cloud can show the page with the new id before it answers, which
    // loads the page again. The id is on the element that was picked, but
    // someone else may have changed the page since.
    return isPageCurrent()
      ? { ...anchor, elementId: result.tid }
      : findInserted(result.tid);
  };
  /** Whether the comment is saved, or refused, with no more for the box to do. */
  const saveInBackground = async (
    target: AnchoredCommentDraft,
    content: JsonContent,
  ): Promise<boolean> => {
    const { updateDraft, clearDraft } = useAnchoredDraftStore.getState();
    // Nothing may replace the draft while the page takes its element's id.
    updateDraft(epicId, target.draftId, { submitting: true });
    const saved = await savePendingComment(
      epicId,
      target,
      content,
      props.stamper ?? null,
    );
    if (saved === null || saved === "page-changed") {
      updateDraft(epicId, target.draftId, { submitting: false });
      if (saved === null) return false;
      // Not that the element is lost: its page may only have been turned.
      setFailure({ draftId: target.draftId, elementNeeded: true });
      return true;
    }
    clearDraft(epicId, target.draftId);
    box.onPosted(saved.threadId);
    onClosed(false);
    return true;
  };
  const submit = async (content: JsonContent): Promise<void> => {
    if (draft === null) return;
    const current = useAnchoredDraftStore.getState().byEpicId[epicId];
    if (current?.draftId !== draft.draftId || current.submitting === true)
      return;
    setFailure(null);
    const origin = captureCommentOrigin(
      getOpenEpicRegistry().peek(epicId),
      epicId,
    );
    if (await saveInBackground(current, content)) return;
    // Before the page is given an id that only this comment needs.
    if (!draftTargetStands(origin, epicId, draft)) {
      setFailure({ draftId: draft.draftId, text: SAVE_COMMENT_FAILED });
      return;
    }
    const hostId = hostClient?.getActiveHostId() ?? null;
    const version =
      hostId === null
        ? null
        : readNegotiatedMethodVersion(hostId, "epic.createCommentThread");
    // Anchored threads negotiate at 1.2; the canvas-point anchor is 1.3's
    // request growth, so an older host must refuse it here rather than
    // reject the wire call.
    const neededMinor = draft.anchor.kind === "canvas-point" ? 3 : 2;
    if (
      version === null ||
      version === false ||
      version.major !== 1 ||
      version.minor < neededMinor
    ) {
      setFailure({
        draftId: draft.draftId,
        text: allowsHostUpdateGuidance(hostId)
          ? "Update the host to comment on this artifact."
          : SAVE_COMMENT_FAILED,
      });
      return;
    }
    useAnchoredDraftStore
      .getState()
      .updateDraft(epicId, draft.draftId, { submitting: true });
    const isFrameDocumentCurrent = captureMarkerFrame(
      draft,
      props.captureFrameDocument,
    );
    let outcomeUnknown = false;
    await prepareAnchor(current, () => isFrameDocumentCurrent?.() ?? true)
      .then(async (anchor) => {
        if (anchor === null || !preparedCommentIsCurrent(epicId, draft)) return;
        if (currentHostClient.current?.getActiveHostId() !== hostId) {
          appLogger.warn("[comments] comment not saved", {
            artifactId,
            reason: "connection-changed",
          });
          setFailure({ draftId: draft.draftId, text: CONNECTION_CHANGED });
          return;
        }
        useAnchoredDraftStore
          .getState()
          .updateDraft(epicId, draft.draftId, { anchor });
        const sent = current.submissions ?? [];
        // Under its key a wording is saved once, however often it is sent.
        const again = sent.find((send) =>
          sameJsonContent(send.content, content),
        );
        const submission = again ?? {
          epicId,
          artifactId,
          artifactType: draft.artifactType,
          content,
          quotedText: draft.quotedText,
          anchor,
          writeKey: crypto.randomUUID(),
        };
        // The id may have been written since the press.
        if (!commentOriginStands(origin)) {
          setFailure({ draftId: draft.draftId, text: SAVE_COMMENT_FAILED });
          return;
        }
        const request = {
          ...submission,
          onUnknownOutcome: () => {
            outcomeUnknown = true;
          },
        };
        bindCommentOrigin(request, origin);
        const result = await createThread
          .mutateAsync(request)
          .catch((error: unknown) => {
            if (error instanceof HostRpcError)
              useAnchoredDraftStore
                .getState()
                .updateDraft(epicId, draft.draftId, {
                  submissions: unansweredAfter(sent, submission, error, hostId),
                });
            throw error;
          });
        useAnchoredDraftStore.getState().clearDraft(epicId, draft.draftId);
        box.onPosted(result.threadId);
        onClosed(false);
      })
      .catch((error: unknown) => {
        if (outcomeUnknown) return;
        const wasWithdrawn = error instanceof HostRequestAbortedError;
        const poolCapabilityRefusal =
          error instanceof HostRpcError &&
          (error.code === "E_HOST_UNSUPPORTED" ||
            error instanceof HostMethodVersionUnsatisfiedError) &&
          !allowsHostUpdateGuidance(hostOfFailedCall(error));
        setFailure({
          draftId: draft.draftId,
          text:
            error instanceof Error && !poolCapabilityRefusal && !wasWithdrawn
              ? error.message
              : SAVE_COMMENT_FAILED,
        });
      })
      .finally(() => {
        useAnchoredDraftStore
          .getState()
          .updateDraft(epicId, draft.draftId, { submitting: false });
      });
  };
  const concealed = useBoxConcealed();
  if (draft === null) return null;
  const content = draft.content ?? null;
  return createPortal(
    <dialog
      ref={floatingRef}
      open
      aria-label="New comment"
      data-slot="anchored-draft-popover"
      className={cn(box.className, concealed && "invisible")}
      // A press on a part of the box that is no control, such as its title,
      // focuses the box itself, where typing goes nowhere.
      onFocus={(event) => {
        if (event.target === event.currentTarget) composer.current?.focus();
      }}
    >
      <DraftTarget
        draft={draft}
        surface={props.surface}
        docked={box.docked}
        focusComment={() => composer.current?.focus()}
      />
      {draft.generatedText ? (
        <p className="mb-2 text-ui-xs text-muted-foreground">
          This text was built by a script; commenting on its container.
        </p>
      ) : null}
      {draft.retargeted && !draft.generatedText ? (
        <p className="mb-2 text-ui-xs text-muted-foreground">
          Built by a script; commenting on its container
        </p>
      ) : null}
      {failure?.draftId === draft.draftId ? (
        <DraftFailureLine
          failure={failure}
          draft={draft}
          surface={props.surface}
        />
      ) : null}
      <CommentComposer
        key={draft.draftId}
        ref={composer}
        epicId={epicId}
        hostClient={hostClient}
        initialContent={null}
        sharedDraft={{
          content,
          dirty: content !== null,
          pending,
          onChange: (content, empty) =>
            useAnchoredDraftStore
              .getState()
              .updateDraft(epicId, draft.draftId, {
                content: empty ? undefined : content,
              }),
        }}
        placeholder="Start a thread…"
        focusOnMount
        submitLabel="Comment"
        isPending={savingComment}
        submitBlocked={!targetStands}
        onSubmit={submit}
        onCancel={() => {
          dismiss();
        }}
        leadingActions={
          <AnchoredDraftSendToChatSlot
            key={draft.draftId}
            surface={props.sendToChat}
            selection={draft.selection}
            readDraft={() =>
              composer.current?.getContent() ?? { type: "doc", content: [] }
            }
            disabled={pending}
            // The box closes once the send lands, so until then its text stays
            // what was sent, and no other pane takes it over.
            onSending={(sending) => {
              setSendingToChat(sending);
              useAnchoredDraftStore
                .getState()
                .updateDraft(epicId, draft.draftId, { submitting: sending });
            }}
            onSent={() => {
              // Sent, not saved: the box closes without the discard prompt,
              // because the text now lives in the chat composer.
              useAnchoredDraftStore
                .getState()
                .clearDraft(epicId, draft.draftId);
              onClosed(false);
            }}
            onFailure={(text) => setFailure({ draftId: draft.draftId, text })}
          />
        }
        className={undefined}
      />
    </dialog>,
    box.container,
  );
}
