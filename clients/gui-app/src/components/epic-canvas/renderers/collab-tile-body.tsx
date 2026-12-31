import { artifactCopyPublication } from "@/stores/epics/artifact-index/artifact-page-cache";
import { publishedChildDelta } from "@/stores/epics/artifact-index/index-write-overlay";
import { DocumentSignInRequired } from "@/components/host/host-sign-in-again";
import { useHostNeedsSignIn } from "@/hooks/host/use-host-credential-status";
import { observeMountedEditorView } from "@/editor-core/observe-mounted-editor-view";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { setArtifactEditorEditable } from "@/editor-core/editor-editability";
import { readEditorSelection } from "@/editor-core/read-editor-selection";
import { useStore } from "zustand";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  FloatingDraftPopover,
  ThreadAnchorHoverPopover,
} from "@/components/comments";
import {
  applyCommentDecorationSnapshot,
  ArtifactLinkPopover,
  ArtifactToolbar,
  deriveCollabUser,
  updateArtifactToolbarPosition,
  type ArtifactCommentAction,
  type ArtifactSendToAction,
  type CollabUser,
} from "@/editor-core";
import { AUTOMATIC_BODY_EDIT_META } from "@/editor-core/automatic-body-edit";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";
import { useActivateCommentThread } from "@/hooks/comments/use-activate-comment-thread";
import {
  useCommentThreadsReadScope,
  useEpicCommentThreadsForClient,
} from "@/hooks/comments/use-epic-comment-threads";
import {
  resolveArtifactCommentThreads,
  useEpicLaneCommentThreads,
  useEpicLaneCommentThreadsDroppedAt,
  type ArtifactCommentThreads,
} from "@/hooks/comments/use-lane-comment-threads";
import { useThreadsWithPending } from "@/hooks/comments/use-threads-with-pending";
import { useHostQueryEntryHash } from "@/hooks/host/use-host-query";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ArtifactAttachmentScopeContext } from "@/lib/attachments/artifact-attachment-scope-context";
import { ArtifactImageRetryProvider } from "@/lib/attachments/artifact-image-retry-provider";
import { useArtifactAttachmentScopeValue } from "@/lib/attachments/use-artifact-attachment-scope-value";
import { CLOUD_LINK_GRACE_MS } from "@/components/epic-canvas/panels/use-cloud-link-grace";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { MobileDrawerVisibleTilePaintReporter } from "@/components/layout/shell/mobile-drawer-history-gate";
import { collabTileNotice } from "./collab-tile-availability-copy";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { LINK_DOWN_ESCALATION_MS } from "@/lib/link-down-escalation";
import { streamSyncingLabel } from "@/lib/sync/stream-syncing-state";
import { SyncingSweepBar } from "@/components/sync/syncing-sweep-bar";
import { useNativeDivScrollRestoration } from "@/hooks/scroll/use-native-div-scroll-restoration";
import {
  EPIC_NODE_PLACEHOLDER_TEXT,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import { consumeArtifactEditorFocus } from "@/lib/artifacts/pending-editor-focus";
import { registerCommentEditor } from "@/lib/comments/comment-editor-registry";
import {
  captureDraftRelativeRange,
  draftQuoteMatchesBody,
} from "@/lib/comments/draft-body-projection";
import { startCommentDraft } from "@/lib/comments/start-comment-draft";
import {
  useEpicArtifactBodyAvailability,
  useEpicArtifactBodySubscribeAnswered,
  useEpicArtifactBodySyncing,
  useEpicArtifactBodyUnsaved,
  useEpicArtifactBodyAwareness,
  useEpicArtifactFragment,
  useEpicCommentsHaveNoUsableRoom,
  useEpicPermissionRole,
  useEpicShown,
  useHeldEpicArtifactBody,
  useOpenEpicId,
} from "@/lib/epic-selectors";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  useArtifactPin,
  useArtifactPinOn,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useRegisterTileFindAdapter } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import {
  commentDraftEditorIdentity,
  useActiveThreadId,
  useCommentThreadsStore,
  useDraftRange,
  useFlashThread,
  useHoverThreadId,
  type DraftRange,
} from "@/stores/comments/comment-threads-store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { observeArtifactBodyEditorMount } from "@/lib/registries/epic-session-body-carry";
import { useHasWaitingHeldEdits } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import {
  useArrangementValue,
  useReadingWidthStyle,
  useRegionShown,
} from "@/lib/layout-overrides";
import type { EpicArtifactRoomAvailability } from "@/stores/epics/open-epic/types";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { EditorContent } from "@tiptap/react";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
  type ComponentProps,
} from "react";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import { ArtifactChildIndex } from "./artifact-child-index";
import { ArtifactHeadingMinimap } from "./artifact-heading-minimap";
import {
  resolveArtifactEditorBackgroundFocusPosition,
  shouldHandleArtifactEditorBackgroundFocus,
} from "./artifact-editor-background-focus";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { EditorFocusBoundary } from "./editor-focus-boundary";
import type { EditorFocusHandover } from "./editor-focus-handover";
import {
  useEditorFocusAvailable,
  useEditorFocusHandover,
} from "./editor-focus-scope-context";
import { createArtifactEditorFindAdapter } from "../tile-find/artifact-editor-find-adapter";
import { seedArtifactTitleHeading } from "./artifact-editor-seed";
import { useArtifactDocTitleFollow } from "./use-artifact-doc-title-follow";
import {
  pasteHtmlKeepingSelection,
  useCollabTileEditor,
  type EditorHandoff,
} from "./use-collab-tile-editor";
import { useArtifactServerActions } from "./use-artifact-server-actions";
import {
  useRepairCommentHighlights,
  type StaleCommentRead,
} from "./use-repair-comment-highlights";
import { useArtifactLinkOpener } from "./use-artifact-link-opener";
import { ArtifactSendTo } from "./artifact-quote/artifact-send-to";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import {
  ARTIFACT_IMAGE_ATTRIBUTE,
  dropsOtherTaskPicture,
  reportOtherTaskPicture,
} from "@/editor-core/extensions/artifact-image-clipboard";
import { useArtifactImagePaste } from "@/hooks/artifacts/use-artifact-image-paste";
import type { UseComposerPasteResult } from "@/hooks/composer/use-composer-paste";

/**
 * Hint shown inside the empty leading title heading of a freshly seeded
 * hand-created artifact. Kind-agnostic - the body hint below already carries
 * the per-kind guidance.
 */
const ARTIFACT_TITLE_PLACEHOLDER = "Untitled";

interface CollabTileBodyProps {
  readonly node: EpicNodeRef;
  readonly viewTabId: string;
  readonly tileId: string;
  readonly isActive: boolean;
  readonly testId: string;
}

interface CollabTileBodyEditorProps extends CollabTileBodyProps {
  readonly heldSource: OpenEpicStoreHandle | undefined;
  readonly focusHandover: EditorFocusHandover;
  readonly fragment: Y.XmlFragment;
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
}

const GUEST_COLLAB_USER: CollabUser = deriveCollabUser({
  userName: "Guest",
  email: null,
});

type ArtifactPasteHandlers = Pick<
  UseComposerPasteResult,
  "onPaste" | "onDrop" | "onDragOver" | "onDragEnter" | "onDragLeave"
> & {
  readonly onPasteCapture: UseComposerPasteResult["onPaste"];
  readonly onDropCapture: UseComposerPasteResult["onDrop"];
};

function containsImageTransfer(data: DataTransfer): boolean {
  if (
    data.files.length > 0 ||
    Array.from(data.items).some((item) => item.kind === "file")
  )
    return true;
  // The clipboard parser checks task membership. Reusing an existing picture
  // needs no server write, even while a task moves between computers.
  const html = data.getData("text/html");
  return /<img(?:\s|>)/i.test(html) && !html.includes(ARTIFACT_IMAGE_ATTRIBUTE);
}

function containsImageFile(data: DataTransfer): boolean {
  return Array.from(data.items).some(
    (item) => item.kind === "file" && item.type.startsWith("image/"),
  );
}

function artifactPasteHandlers(
  enabled: boolean,
  paste: UseComposerPasteResult | null,
  canInsert: () => boolean,
  { editor, epicId }: { editor: Editor | null; epicId: string },
): Partial<ArtifactPasteHandlers> {
  // A pasted or dropped image file waits in the image hook until the server
  // that holds the task can take it, so it is not stripped while the task moves.
  const waitsForMove = (data: DataTransfer): boolean =>
    paste !== null && containsImageFile(data);
  // Tiptap schedules deletion in the source before the target decides whether
  // to accept a drop. Its handler runs even on a read-only page.
  const onDropCapture: ArtifactPasteHandlers["onDropCapture"] = (event) => {
    const otherTask = dropsOtherTaskPicture(
      event.dataTransfer.getData("text/html"),
      epicId,
    );
    if (
      otherTask ||
      (enabled &&
        !canInsert() &&
        !waitsForMove(event.dataTransfer) &&
        containsImageTransfer(event.dataTransfer))
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (otherTask) reportOtherTaskPicture();
    }
  };
  if (!enabled) return { onDropCapture };
  return {
    onPasteCapture: (event) => {
      if (
        !canInsert() &&
        !waitsForMove(event.clipboardData) &&
        containsImageTransfer(event.clipboardData)
      ) {
        event.preventDefault();
        event.stopPropagation();
        const text = event.clipboardData.getData("text/plain");
        if (text.length > 0 && editor !== null && editor.isEditable) {
          editor.view.dispatch(editor.state.tr.insertText(text));
        } else if (editor !== null && editor.isEditable) {
          const html = event.clipboardData.getData("text/html");
          const template = document.createElement("template");
          template.innerHTML = html;
          template.content
            .querySelectorAll("img, script, style")
            .forEach((node) => node.remove());
          pasteHtmlKeepingSelection(editor, template.innerHTML);
        }
      }
    },
    onDropCapture,
    onPaste: (event) => {
      if (canInsert() || waitsForMove(event.clipboardData))
        paste?.onPaste(event);
    },
    onDrop: (event) => {
      if (canInsert() || waitsForMove(event.dataTransfer)) paste?.onDrop(event);
    },
    onDragOver: (event) => {
      if (canInsert()) paste?.onDragOver(event);
    },
    onDragEnter: (event) => {
      if (canInsert()) paste?.onDragEnter(event);
    },
    onDragLeave: (event) => paste?.onDragLeave(event),
  };
}

/**
 * Shared body for spec / ticket / story tiles. Resolves the node's
 * `Y.XmlFragment` from the per-Epic Y.Doc and wires it into a live Tiptap
 * editor with collaboration + caret presence. Re-gates `editable` whenever
 * the user's permission role changes so a viewer-downgrade synchronously
 * locks the surface.
 */
export function CollabTileBody(props: CollabTileBodyProps) {
  // `useEpicArtifactFragment` takes the artifact-room lease itself, which is
  // what materializes the room and pins it for this editor's lifetime.
  const held = useHeldEpicArtifactBody(props.node.id);
  const heldSource = held?.source;
  const fragment = useEpicArtifactFragment(props.node.id, heldSource);
  const artifactRoomAwareness = useEpicArtifactBodyAwareness(
    props.node.id,
    heldSource,
  );
  const bodyAvailability = useEpicArtifactBodyAvailability(
    props.node.id,
    heldSource,
  );
  const bodySubscribeAnswered = useEpicArtifactBodySubscribeAnswered(
    props.node.id,
    heldSource,
  );
  const taskShown = useEpicShown();
  const epicId = useOpenEpicId();
  const { tileId, node } = props;
  useEffect(() => {
    if (!bodySubscribeAnswered || bodyAvailability !== "unavailable") return;
    const store = useCommentThreadsStore.getState();
    const draft = store.draftByEpicId[epicId] ?? null;
    if (draftRangeOwnedByTile(draft, tileId, node.id) !== null) {
      store.clearDraft(epicId);
    }
  }, [bodyAvailability, bodySubscribeAnswered, epicId, node.id, tileId]);
  const fragmentDoc = fragment?.doc ?? null;
  const focusHandover = useEditorFocusHandover(
    epicId,
    props.viewTabId,
    node.instanceId,
    node.id,
  );

  /**
   * Remember an answer until remount. A viewer downgrade can empty the map,
   * and a dropped body should not wait out another 15 s as if never asked.
   * Seed from the current answer and update during render so a refusal is
   * visible immediately, without a placeholder frame.
   *
   * A reset for reseeding or a fresh viewer subscription can also empty the
   * map. The body plane cannot distinguish that gap from a lasting drop, so
   * the tile can briefly report refusal while a new answer is in flight.
   */
  const [bodyAnsweredOnce, setBodyAnsweredOnce] = useState(
    bodySubscribeAnswered,
  );
  if (bodySubscribeAnswered && !bodyAnsweredOnce) {
    setBodyAnsweredOnce(true);
  }

  const bodyPending =
    (!taskShown && held === null) ||
    fragment === null ||
    fragmentDoc === null ||
    artifactRoomAwareness === null;

  /**
   * Remember binding per artifact to distinguish reconnects from first opens.
   * A retained replica shows status beside the editor. Count a binding even
   * before first paint because Tiptap creates the editor in an effect and
   * the room can disconnect in between.
   */
  const [bodyBoundForId, setBodyBoundForId] = useState<string | null>(
    bodyPending ? null : props.node.id,
  );
  if (!bodyPending && bodyBoundForId !== props.node.id) {
    setBodyBoundForId(props.node.id);
  }
  const bodyBoundOnce = bodyBoundForId === props.node.id;

  // Invariant 6. The artifact room is doc-scoped rather than host-scoped, so
  // this bounds on the node itself rather than reaching for a host lease -
  // there is no host here whose name would tell the reader anything.
  const loadBudgetElapsed = useLoadDeadline(
    bodyPending ? props.node.id : null,
    TILE_CONTENT_BUDGET_MS,
  );

  if (bodyPending) {
    return (
      <CollabTileSkeleton
        testId={props.testId}
        bodyAvailability={bodyAvailability}
        subscribeAnswered={bodyAnsweredOnce}
        bodyBoundOnce={bodyBoundOnce}
        budgetElapsed={loadBudgetElapsed}
      />
    );
  }

  return (
    <CollabTileBodyEditor
      {...props}
      heldSource={heldSource}
      focusHandover={focusHandover}
      fragment={fragment}
      doc={fragmentDoc}
      awareness={artifactRoomAwareness}
    />
  );
}

/**
 * An unanswered subscription can look unavailable. Wait for an answer
 * before reporting refusal, and bound the placeholder by the load deadline.
 * Retrying a first open is still loading. Only a previously bound body
 * can be reconnecting. Keep these signals separate in the DOM so a stuck
 * load can be diagnosed without reproducing it.
 */
function CollabTileSkeleton(props: {
  readonly testId: string;
  readonly bodyAvailability: EpicArtifactRoomAvailability;
  readonly subscribeAnswered: boolean;
  readonly bodyBoundOnce: boolean;
  readonly budgetElapsed: boolean;
}) {
  const readingWidth = useReadingWidthStyle();
  const signIn = useHostNeedsSignIn(useTabHostId());
  if (signIn) return <DocumentSignInRequired />;
  const testIdSuffix =
    props.subscribeAnswered && props.bodyAvailability === "unavailable"
      ? "unavailable"
      : "loading";
  const notice = collabTileNotice(
    props.bodyAvailability,
    props.budgetElapsed,
    props.subscribeAnswered,
    props.bodyBoundOnce,
  );

  return (
    <div
      data-testid={`${props.testId}-${testIdSuffix}`}
      data-artifact-room-availability={props.bodyAvailability}
      data-body-subscribe-answered={props.subscribeAnswered ? "true" : "false"}
      data-body-bound-once={props.bodyBoundOnce ? "true" : "false"}
      data-budget-elapsed={props.budgetElapsed ? "true" : "false"}
      className={cn(
        "mx-auto flex w-full flex-col gap-3 px-6 py-8",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {notice === null ? (
        <>
          {/* muted-fill-ok: tile body renders on the epic canvas, and
              --canvas never equals --muted in any theme */}
          <div className="h-4 w-1/3 animate-pulse rounded bg-muted" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
        </>
      ) : (
        <p
          role="status"
          aria-live="polite"
          className="text-ui-sm text-muted-foreground"
        >
          {notice}
        </p>
      )}
    </div>
  );
}

/**
 * The empty-doc authoring placeholder ("Describe what you want to build…").
 * A container (any artifact with children) renders its child index below the
 * body, so the placeholder both fights that index and prompts the wrong
 * thing - suppressed when children exist; the body stays editable for an
 * optional overview.
 */
function bodyPlaceholderText(
  nodeType: CollabTileBodyEditorProps["node"]["type"],
  hasChildren: boolean,
): string {
  if (hasChildren) return "";
  return isMarkdownArtifactKind(nodeType)
    ? EPIC_NODE_PLACEHOLDER_TEXT[nodeType]
    : "Start writing…";
}

/**
 * The draft selection range, only when THIS tile's artifact owns it - a
 * sibling pane's draft in the same Epic must not decorate this editor.
 */
function draftRangeOwnedByTile(
  draft: DraftRange | null,
  tileId: string,
  artifactId: string,
): DraftRange | null {
  if (
    draft === null ||
    draft.tileId !== tileId ||
    draft.artifactId !== artifactId
  ) {
    return null;
  }
  return draft;
}

function useOwnedDraftForBody(args: {
  readonly epicId: string;
  readonly tileId: string;
  readonly artifactId: string;
  readonly doc: Y.Doc;
  readonly editor: Editor | null;
  readonly bodyReadOnly: boolean;
  readonly commentsUnavailable: boolean;
  readonly hasPositiveLoss: boolean;
}) {
  const {
    epicId,
    tileId,
    artifactId,
    doc: propDoc,
    editor,
    bodyReadOnly,
    commentsUnavailable,
    hasPositiveLoss,
  } = args;
  const doc =
    editor === null || editor.isDestroyed
      ? propDoc
      : (editorYjsBinding(editor)?.doc ?? propDoc);
  const draft = useDraftRange(epicId);
  const ownedDraft = draftRangeOwnedByTile(draft, tileId, artifactId);
  const editorIdentity =
    editor === null || ownedDraft === null
      ? null
      : commentDraftEditorIdentity(editor);
  const draftId = ownedDraft?.draftId ?? null;
  const needsValidation =
    ownedDraft !== null &&
    (ownedDraft.bodyDoc !== doc || ownedDraft.bodyEditor !== editorIdentity);
  useLayoutEffect(() => {
    const store = useCommentThreadsStore.getState();
    if (draftId === null) return;
    if (hasPositiveLoss) {
      store.clearDraft(epicId);
      return;
    }
    if (!needsValidation) {
      if (commentsUnavailable || bodyReadOnly) {
        store.clearDraft(epicId);
      }
      return;
    }
    if (editor === null || editorIdentity === null) return;

    const restoreDraft = () => {
      const current = useCommentThreadsStore.getState().draftByEpicId[epicId];
      if (
        current?.draftId !== draftId ||
        (current.bodyEditor === editorIdentity && current.bodyDoc === doc) ||
        commentsUnavailable ||
        bodyReadOnly ||
        editor.isDestroyed ||
        !draftQuoteMatchesBody(editor.state.doc, current)
      )
        return;

      store.updateDraft(epicId, current.draftId, {
        bodyDoc: doc,
        bodyEditor: editorIdentity,
        bodyRelativeRange: captureDraftRelativeRange(editor, doc, current),
      });
      // This transaction does not focus or scroll the body. The draft
      // decoration keeps the selection visible while the composer owns focus.
      editor.commands.setTextSelection({ from: current.from, to: current.to });
    };

    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      if (transaction.getMeta(ySyncPluginKey) !== undefined) {
        restoreDraft();
        return;
      }
      if (
        transaction.getMeta("addToHistory") === false ||
        transaction.getMeta(AUTOMATIC_BODY_EDIT_META) === true ||
        transaction.before.eq(transaction.doc)
      )
        return;
      const current = useCommentThreadsStore.getState().draftByEpicId[epicId];
      if (
        current?.draftId === draftId &&
        current.bodyEditor !== editorIdentity
      ) {
        store.clearDraft(epicId);
      }
    };

    // A readable seed can still be an older local copy. Keep the saved
    // offsets until an incoming projection matches, or the draft is retired.
    return observeMountedEditorView(editor, () => {
      editor.on("transaction", onTransaction);
      restoreDraft();
      return () => {
        editor.off("transaction", onTransaction);
      };
    });
  }, [
    bodyReadOnly,
    commentsUnavailable,
    hasPositiveLoss,
    doc,
    draftId,
    editor,
    editorIdentity,
    epicId,
    needsValidation,
  ]);

  const from = ownedDraft?.from ?? null;
  const to = ownedDraft?.to ?? null;
  const range = useMemo(
    () => (from === null || to === null ? null : { from, to }),
    [from, to],
  );
  return {
    ownedDraftRange: needsValidation ? null : range,
    canShowDraft: !needsValidation,
  };
}

/**
 * Whether the artifact has children. Where the task is read through the
 * index lane: while its pinned row counts any, or a move into it from this
 * device is in flight. A move out never empties it before an answer does:
 * the row counts a folder once, however many of its artifacts move. While the
 * pin waits, the row last answered counts. Else from the projection.
 */
function useArtifactHasChildren(artifactId: string): boolean {
  const view = useArtifactPinOn(
    useArtifactIndexDisplaySession(),
    artifactId,
    "row",
  );
  return useEpicStore((state) => {
    if (view === null) {
      return (
        Object.hasOwn(state.tree.childrenByParent, artifactId) &&
        state.tree.childrenByParent[artifactId].length > 0
      );
    }
    const answer = view.state === "pending" ? view.previous : view;
    if (answer?.state !== "live") return false;
    const { artifact, childCount } = answer.row;
    const { indexWrites } = state;
    const movedIn = Math.max(0, indexWrites.childDeltas.get(artifactId) ?? 0);
    return (
      childCount +
        movedIn +
        publishedChildDelta(
          artifactId,
          artifactCopyPublication(artifact),
          indexWrites,
          false,
        ) >
      0
    );
  });
}

/**
 * Whether the artifact's record has left the body's kind, or been deleted:
 * from its pin's current answer where the task is read through the index
 * lane, so a pin not answered yet loses nothing; else from the projection.
 */
function useArtifactRecordLoss(
  handle: OpenEpicStoreHandle,
  artifactId: string,
  artifactKind: EpicNodeRef["type"],
): { readonly kindChanged: boolean; readonly artifactDeleted: boolean } {
  const view = useArtifactPin(artifactId, "row");
  const projectedKindChanged = useStore(handle.store, (state) => {
    if (view !== null || !Object.hasOwn(state.artifacts.byId, artifactId)) {
      return false;
    }
    return state.artifacts.byId[artifactId].kind !== artifactKind;
  });
  const projectedDeleted = useStore(
    handle.store,
    (state) =>
      view === null && Object.hasOwn(state.deletedArtifacts.byId, artifactId),
  );
  if (view === null) {
    return {
      kindChanged: projectedKindChanged,
      artifactDeleted: projectedDeleted,
    };
  }
  return {
    kindChanged:
      view.state === "live" && view.row.artifact.kind !== artifactKind,
    artifactDeleted: view.state === "deleted",
  };
}

/**
 * The body's permissions; a moving task's body is read-only and takes no
 * new comment, while the server's refusal stays the real guard.
 */
function useArtifactBodyPermissions(
  artifactId: string,
  artifactKind: EpicNodeRef["type"],
  commentsSupported: boolean,
  bodyHandle: OpenEpicStoreHandle,
) {
  const permissions = useHeldArtifactBodyPermissions(
    artifactId,
    artifactKind,
    commentsSupported,
    bodyHandle,
  );
  const taskMoving = useTaskMoveFreeze(useOpenEpicHandle().epicId) !== null;
  return taskMoving
    ? {
        ...permissions,
        editable: false,
        serverEditable: false,
        canDraftComment: false,
      }
    : permissions;
}

function useHeldArtifactBodyPermissions(
  artifactId: string,
  artifactKind: EpicNodeRef["type"],
  commentsSupported: boolean,
  bodyHandle: OpenEpicStoreHandle,
) {
  const activeRole = useEpicPermissionRole();
  const activeHandle = useOpenEpicHandle();
  const accessLost = useStore(
    activeHandle.store,
    (state) => state.accessLost || state.epicDeleted !== null,
  );
  const heldRole = useStore(bodyHandle.store, (state) => state.permissionRole);
  const heldAccessLost = useStore(
    bodyHandle.store,
    (state) => state.accessLost || state.epicDeleted !== null,
  );
  const role = accessLost || heldAccessLost ? null : (activeRole ?? heldRole);
  const activeReadOnly = useStore(
    activeHandle.store,
    (state) => state.artifactRooms.readOnlyByArtifactId?.[artifactId] === true,
  );
  const { kindChanged, artifactDeleted } = useArtifactRecordLoss(
    activeHandle,
    artifactId,
    artifactKind,
  );
  const bodyReadOnly = useStore(
    bodyHandle.store,
    (state) => state.artifactRooms.readOnlyByArtifactId?.[artifactId] === true,
  );
  const displayedWriter = useStore(bodyHandle.store, (state) => {
    if (!("displayedWriterByArtifactId" in state)) return "legacy";
    const values: unknown = Reflect.get(state, "displayedWriterByArtifactId");
    if (typeof values !== "object" || values === null) return "unestablished";
    const value: unknown = Reflect.get(values, artifactId);
    return value === "writable" || value === "lost" ? value : "unestablished";
  });
  const legacyLoss =
    accessLost ||
    heldAccessLost ||
    artifactDeleted ||
    activeReadOnly ||
    bodyReadOnly ||
    kindChanged;
  const hasPositiveLoss =
    displayedWriter === "legacy" ? legacyLoss : displayedWriter === "lost";
  const displayedEditable =
    displayedWriter === "legacy"
      ? !legacyLoss && isEditableRole(role)
      : displayedWriter === "writable";
  return {
    bodyReadOnly:
      displayedWriter === "legacy" ? bodyReadOnly : displayedWriter === "lost",
    activeRole,
    hasPositiveLoss,
    editable: displayedEditable,
    serverEditable:
      !legacyLoss && isEditableRole(role) && isEditableRole(activeRole),
    canDraftComment: !hasPositiveLoss && commentsSupported,
  };
}

function currentThreadsForHighlightRepair(
  resolved: ArtifactCommentThreads,
  {
    commentsSupported,
    bodySyncing,
    laneDroppedAt,
    poll,
  }: {
    readonly commentsSupported: boolean;
    readonly bodySyncing: boolean;
    readonly laneDroppedAt: number | null;
    readonly poll: {
      readonly isSuccess: boolean;
      readonly isStale: boolean;
      readonly isPlaceholderData: boolean;
      readonly dataUpdatedAt: number;
      readonly refetch: StaleCommentRead["refetch"];
    };
  },
): {
  readonly threads: ArtifactCommentThreads["threads"];
  readonly ready: boolean;
  readonly staleRead: StaleCommentRead | null;
  readonly pollUpdatedAt?: number;
} {
  const ready = commentsSupported && !bodySyncing;
  const waiting = { threads: null, ready, staleRead: null };
  if (!ready || resolved.threads === null) return waiting;
  if (resolved.source === "state-lane") {
    return laneDroppedAt === null
      ? { ...waiting, threads: resolved.threads }
      : waiting;
  }
  if (poll.isPlaceholderData) return waiting;
  if (poll.isStale) {
    return {
      ...waiting,
      staleRead: {
        updatedAt: poll.dataUpdatedAt,
        refetch: poll.refetch,
      },
    };
  }
  if (!poll.isSuccess) return waiting;
  return {
    ...waiting,
    threads: resolved.threads,
    pollUpdatedAt: poll.dataUpdatedAt,
  };
}

function CommentSurfaces(props: {
  readonly editor: Editor | null;
  readonly artifactType:
    | ComponentProps<typeof FloatingDraftPopover>["artifactType"]
    | null;
  readonly commentsSupported: boolean;
  readonly canDraftComment: boolean;
  readonly canShowDraft: boolean;
  readonly preserveDraft: boolean;
  readonly draft: Omit<
    ComponentProps<typeof FloatingDraftPopover>,
    "editor" | "artifactType"
  >;
  readonly hover: Omit<
    ComponentProps<typeof ThreadAnchorHoverPopover>,
    "editor" | "artifactType"
  >;
}) {
  const {
    editor,
    artifactType,
    commentsSupported,
    canDraftComment,
    canShowDraft,
    preserveDraft,
    draft,
    hover,
  } = props;
  if (
    editor === null ||
    artifactType === null ||
    (!commentsSupported && !preserveDraft)
  )
    return null;
  return (
    <>
      {(canDraftComment || preserveDraft) && canShowDraft ? (
        <FloatingDraftPopover
          {...draft}
          editor={editor}
          artifactType={artifactType}
        />
      ) : null}
      {commentsSupported ? (
        <ThreadAnchorHoverPopover
          {...hover}
          editor={editor}
          artifactType={artifactType}
        />
      ) : null}
    </>
  );
}

function CollabTileBodyEditor(props: CollabTileBodyEditorProps) {
  const readingWidth = useReadingWidthStyle();
  const dock = use(TileDockContext);
  const {
    node,
    viewTabId,
    tileId,
    isActive,
    testId,
    heldSource,
    focusHandover,
    fragment,
    doc,
    awareness,
  } = props;
  const profile = useAuthStore((s) => s.profile);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(
    null,
  );
  const isOnScreen = useTileBodyVisible();
  const editorRootRef = useRef<HTMLDivElement>(null);
  const headingMinimapRefreshRef = useRef<() => void>(() => undefined);
  const epicId = useOpenEpicId();
  const commentArtifactKind = isMarkdownArtifactKind(node.type)
    ? node.type
    : null;

  const user = useMemo<CollabUser>(
    () => (profile === null ? GUEST_COLLAB_USER : deriveCollabUser(profile)),
    [profile],
  );

  // Local rooms have a durable comment provider. Promotion can leave neither
  // provider ready. Keep comments gated across reconnects so clearing the
  // durability state cannot briefly offer a draft that would then be lost.
  const commentsUnavailable = useEpicCommentsHaveNoUsableRoom();
  const commentsSupported =
    commentArtifactKind !== null && !commentsUnavailable;
  const activeHandle = useOpenEpicHandle();
  const bodyHandle = heldSource ?? activeHandle;
  const {
    bodyReadOnly,
    editable,
    serverEditable,
    canDraftComment,
    activeRole,
    hasPositiveLoss,
  } = useArtifactBodyPermissions(
    node.id,
    node.type,
    commentsSupported,
    bodyHandle,
  );
  const {
    blockChrome,
    canWrite: canUseServer,
    canComment: canUseComments,
    canNavigate,
    canNavigateNow,
    canWriteNow: canInsertImage,
    canCommentNow: mayUseComments,
    subscribeReadiness,
    isMovePending,
  } = useArtifactServerActions({
    handle: activeHandle,
    epicId,
    viewTabId,
    artifactId: node.id,
    artifactKind: node.type,
    held: heldSource !== undefined,
    editable: serverEditable,
    canDraftComment,
    hasRole: activeRole !== null,
  });
  const preserveDraftDuringMove = isMovePending && !hasPositiveLoss;
  const { openLink: openArtifactLink } = useArtifactLinkOpener({
    epicId,
    artifactId: node.id,
    viewTabId,
    canNavigate: canNavigateNow,
  });
  const mayUseCommentsRef = useRef(mayUseComments);
  useLayoutEffect(() => {
    mayUseCommentsRef.current = mayUseComments;
  }, [mayUseComments]);
  const setDraft = useCommentThreadsStore((s) => s.setDraft);
  const activeThreadId = useActiveThreadId(epicId);
  const hoverThreadId = useHoverThreadId(epicId);
  const flashThread = useFlashThread(epicId);
  const tabHostClient = useTabHostClient();
  // The lane root lacks attachment bytes, so host reads need the epic and
  // artifact IDs for authorization. Resolve the scope once per tile to avoid
  // a directory observer per image.
  const artifactAttachmentScope = useArtifactAttachmentScopeValue(
    epicId,
    node.id,
    useTabHostId(),
    tabHostClient,
  );
  // Read BEFORE the query below, which now takes it: the poll has to know
  // whether the lane is still pushing to decide its cadence.
  const laneDroppedAt = useEpicLaneCommentThreadsDroppedAt();
  const commentThreadAddress = {
    epicId,
    artifactType: commentArtifactKind ?? ("spec" as const),
    artifactId: node.id,
  };
  const threadsQuery = useEpicCommentThreadsForClient({
    client: tabHostClient,
    ...commentThreadAddress,
    options: { enabled: commentsSupported, laneDroppedAt },
  });
  const clearFlashThread = useCommentThreadsStore((s) => s.clearFlashThread);

  // The state lane's records for this artifact, or `null` where it has said
  // nothing. Resolved once here and fed to the decoration sets AND the hover
  // preview below, because they must agree by construction: a thread the
  // preview can show while `liveThreadIds` has never heard of it is a thread
  // whose anchor the decoration layer strips as an orphan, leaving nothing to
  // hover.
  const laneThreads = useEpicLaneCommentThreads(node.id);
  const commentThreads = useMemo(
    () =>
      resolveArtifactCommentThreads({
        laneThreads,
        laneDroppedAt,
        pollThreads:
          threadsQuery.data === undefined ? null : threadsQuery.data.threads,
        pollRequestedAt: threadsQuery.data?.requestedAt ?? null,
      }),
    [laneDroppedAt, laneThreads, threadsQuery.data],
  );
  const shownThreads = useThreadsWithPending(
    epicId,
    node.id,
    commentThreads.threads,
  );
  const resolvedThreadIds = useMemo(
    () =>
      (shownThreads ?? []).reduce(
        (ids, thread) => (thread.resolved ? ids.add(thread.threadId) : ids),
        new Set<string>(),
      ),
    [shownThreads],
  );
  // Keep null until a source resolves the list. A silent lane or pending
  // comment alone cannot establish that an anchor is orphaned. Once loaded,
  // filter decorations for missing threads to handle old orphan marks.
  const liveThreadIds = useMemo<ReadonlySet<string> | null>(
    () =>
      commentThreads.threads === null || shownThreads === null
        ? null
        : new Set(shownThreads.map((thread) => thread.threadId)),
    [commentThreads.threads, shownThreads],
  );
  // Stable callback for the keymap extension. Reads via closure; the
  // extension caches it on `this.options` so a callback identity flip
  // would NOT reach it without rebuilding the editor - keeping the deps
  // tight to the tile/node owner so the saved draft cannot leak to a
  // sibling pane in the same Epic.
  const onCommentShortcut = useMemo<
    ((editor: Editor) => boolean) | null
  >(() => {
    if (!canDraftComment) return null;
    return (ed) => {
      if (!mayUseCommentsRef.current()) return true;
      return startCommentDraft(
        ed,
        { epicId, tabId: viewTabId, tileId, artifactId: node.id, bodyDoc: doc },
        setDraft,
      ).started;
    };
  }, [canDraftComment, doc, epicId, viewTabId, tileId, node.id, setDraft]);

  const hasChildren = useArtifactHasChildren(node.id);
  const installHandle: OpenEpicStoreHandle & {
    readonly registerBodyEditorInstall?: (
      artifactId: string,
      handoff: EditorHandoff,
    ) => () => void;
  } = bodyHandle;
  const registerHandoff = useCallback(
    (handoff: EditorHandoff) =>
      installHandle.registerBodyEditorInstall?.(node.id, handoff),
    [installHandle, node.id],
  );
  const editor = useCollabTileEditor({
    doc,
    fragment,
    awareness,
    editable,
    user,
    onCommentShortcut,
    anchorScope:
      commentArtifactKind !== null ? { epicId, artifactId: node.id } : null,
    placeholderText: bodyPlaceholderText(node.type, hasChildren),
    titlePlaceholderText: ARTIFACT_TITLE_PLACEHOLDER,
    focusHandover,
    registerHandoff,
  });
  useLayoutEffect(() => {
    if (editor !== null && !editable) setArtifactEditorEditable(editor, false);
  }, [editor, editable]);
  const focusAvailable = useEditorFocusAvailable(editable);
  const canRestoreFocus = useEffectEvent(() => focusAvailable);
  useLayoutEffect(() => {
    if (editor === null) return undefined;
    return observeArtifactBodyEditorMount(
      node.id,
      node.type,
      activeHandle,
      heldSource,
    );
  }, [activeHandle, editor, heldSource, node.id, node.type]);
  useLayoutEffect(() => {
    if (!editable || editor === null) return undefined;
    // A restore that ends after this registration's cleanup (the tile turned
    // read-only or unmounted) must not make the editor editable again.
    let registered = true;
    const unregister = bodyHandle.registerBodyWriter?.(node.id, (suspended) => {
      if (!registered) return;
      if (suspended && canRestoreFocus()) focusHandover.capture(editor);
      const selection = editor.view.hasFocus()
        ? readEditorSelection(editor.view)
        : null;
      setArtifactEditorEditable(editor, !suspended);
      if (selection !== null && !selection.eq(editor.state.selection)) {
        editor.view.dispatch(editor.state.tr.setSelection(selection));
      }
      if (!suspended && canRestoreFocus()) focusHandover.restore(editor);
    });
    return () => {
      registered = false;
      unregister?.();
    };
  }, [bodyHandle, doc, editable, editor, focusHandover, node.id]);
  const { ownedDraftRange, canShowDraft } = useOwnedDraftForBody({
    epicId,
    tileId,
    artifactId: node.id,
    doc,
    editor,
    bodyReadOnly,
    commentsUnavailable: commentsUnavailable && !preserveDraftDuringMove,
    hasPositiveLoss,
  });
  const bodySyncing = useEpicArtifactBodySyncing(node.id);
  const { cacheKeyIdentity } = useCommentThreadsReadScope(
    tabHostClient,
    epicId,
  );
  const commentThreadReadHash = useHostQueryEntryHash({
    client: tabHostClient,
    method: "epic.listCommentThreads",
    params: commentThreadAddress,
    cacheKeyIdentity,
  });
  const repairReadScope = useMemo(
    () => ({ hostClient: tabHostClient, commentThreadReadHash }),
    [tabHostClient, commentThreadReadHash],
  );
  useRepairCommentHighlights({
    editor,
    fragment,
    ...currentThreadsForHighlightRepair(commentThreads, {
      commentsSupported,
      bodySyncing,
      laneDroppedAt,
      poll: threadsQuery,
    }),
    editable,
    readScope: repairReadScope,
  });
  const artifactImagePaste = useArtifactImagePaste(editor, epicId, node.id, {
    canInsert: canInsertImage,
    subscribe: subscribeReadiness,
  });

  // Notion-style title inheritance: a hand-created artifact whose title still
  // follows the doc renames itself from the leading `# ` heading as the user
  // types, so the tab / sidebar title mirrors the document title.
  useArtifactDocTitleFollow({
    editor,
    epicId,
    node,
    viewTabId,
    editable,
    serverReady: canUseServer,
    isServerReady: canInsertImage,
    subscribeReadiness,
  });

  // Only the creating client requests a title, so collaborators cannot seed
  // it twice. Wait for an active tile to avoid stealing focus. Check emptiness
  // before consuming the request because content can arrive first. Preserve
  // both that content and the token. Focus the heading for title follow.
  useEffect(() => {
    if (editor === null) return;
    if (!isActive || !editable) return;
    if (!isMarkdownArtifactKind(node.type)) return;
    return observeMountedEditorView(editor, () => {
      if (!editor.isEmpty) return;
      if (!consumeArtifactEditorFocus(node.id, node.instanceId)) return;
      seedArtifactTitleHeading(editor);
      editor.commands.focus("start");
    });
  }, [editor, isActive, editable, node.id, node.instanceId, node.type]);

  const commentAction = useMemo<ArtifactCommentAction | null>(() => {
    if (!canDraftComment || editor === null) return null;
    return {
      onStart: () => {
        if (!mayUseComments()) return;
        startCommentDraft(
          editor,
          {
            epicId,
            tabId: viewTabId,
            tileId,
            artifactId: node.id,
            bodyDoc: doc,
          },
          setDraft,
        );
      },
    };
  }, [
    canDraftComment,
    mayUseComments,
    doc,
    editor,
    epicId,
    viewTabId,
    tileId,
    node.id,
    setDraft,
  ]);

  // The same artifact kinds that take comments can be sent to a chat.
  const sendToAction = useMemo<ArtifactSendToAction | null>(() => {
    if (commentArtifactKind === null || editor === null) return null;
    return {
      render: (menuContainer) => (
        <ArtifactSendTo
          epicId={epicId}
          viewTabId={viewTabId}
          artifactId={node.id}
          artifactKind={commentArtifactKind}
          editor={editor}
          menuContainer={menuContainer}
          canAct={canNavigateNow}
        />
      ),
    };
  }, [canNavigateNow, commentArtifactKind, editor, epicId, node.id, viewTabId]);
  const selectionSurfaceOpen = isSelectionSurfaceOpen({
    ownedDraftRange,
    linkPopoverOpen,
  });

  useEffect(() => {
    const rootElement = editorRootRef.current;
    if (rootElement === null || editor === null || !isActive || !editable) {
      return;
    }

    const handleBackgroundMouseDown = (event: MouseEvent): void => {
      if (event.target === null || editor.isDestroyed) return;
      if (
        !shouldHandleArtifactEditorBackgroundFocus({
          editor,
          eventButton: event.button,
          eventTarget: event.target,
          rootElement,
          clientX: event.clientX,
        })
      ) {
        return;
      }

      const focusPosition = resolveArtifactEditorBackgroundFocusPosition(
        editor,
        event.clientX,
        event.clientY,
      );
      editor.commands.focus(focusPosition, { scrollIntoView: false });
    };

    rootElement.addEventListener("mousedown", handleBackgroundMouseDown);
    return () => {
      rootElement.removeEventListener("mousedown", handleBackgroundMouseDown);
    };
  }, [editor, isActive, editable]);

  // Shared by the floating-draft `onCreated` callback, the anchor tap and the
  // hover popover's click, so every path lands on the same surface.
  const activateThread = useActivateCommentThread({
    epicId,
    artifactId: node.id,
    viewTabId,
    tileInstanceId: node.instanceId,
  });
  const onActivateThread = useCallback(
    (threadId: string) => {
      if (canNavigateNow()) activateThread(threadId);
    },
    [activateThread, canNavigateNow],
  );

  useEffect(() => {
    if (flashThread === null) return;
    const timeout = window.setTimeout(() => {
      clearFlashThread(epicId, flashThread.nonce);
    }, 1_000);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [epicId, flashThread, clearFlashThread]);

  useEffect(() => {
    if (editor === null || !commentsSupported) return;
    return observeMountedEditorView(editor, () =>
      registerCommentEditor({
        epicId,
        artifactId: node.id,
        tileInstanceId: node.instanceId,
        editor,
        isActive,
        isOnScreen,
      }),
    );
  }, [
    editor,
    commentsSupported,
    epicId,
    node.id,
    node.instanceId,
    isActive,
    isOnScreen,
  ]);

  useEffect(() => {
    if (editor === null || !commentsSupported) return;
    return observeMountedEditorView(editor, () =>
      applyCommentDecorationSnapshot(editor, {
        activeThreadId,
        hoverThreadId,
        flashThreadId: flashThread?.threadId ?? null,
        resolvedThreadIds,
        liveThreadIds,
        draftRange: ownedDraftRange,
      }),
    );
  }, [
    editor,
    doc,
    commentsSupported,
    activeThreadId,
    hoverThreadId,
    flashThread,
    resolvedThreadIds,
    liveThreadIds,
    ownedDraftRange,
  ]);

  // Preserve the document's reading position across epic switches and remount.
  // Gated on the editor existing so restore waits for real content to lay out.
  const {
    scrollContainerRef: scrollRestorationRef,
    onScroll: onScrollRestoration,
  } = useNativeDivScrollRestoration(node.instanceId, editor !== null);
  const setScrollContainerRef = useCallback(
    (element: HTMLDivElement | null): void => {
      editorRootRef.current = element;
      setScrollContainer(element);
      scrollRestorationRef(element);
    },
    [scrollRestorationRef],
  );
  const onScroll = useCallback(
    (event: UIEvent<HTMLDivElement>): void => {
      onScrollRestoration(event);
      // Pure arithmetic against the rail's cached heading offsets - kept on
      // this existing handler so the rail never attaches a scroll listener of
      // its own (the lesson the chat rail's own consolidation encodes).
      headingMinimapRefreshRef.current();
      if (editor === null || selectionSurfaceOpen) return;
      // TipTap's native BubbleMenu scroll listener is trailing-debounced.
      // Drive its documented escape hatch from this existing handler so the
      // selection toolbar tracks every native tile scroll event immediately.
      updateArtifactToolbarPosition(editor);
    },
    [editor, onScrollRestoration, selectionSurfaceOpen],
  );

  // The heading rail is a sibling of the scroller, not a child: the scroller is
  // its own positioning context, so an overlay inside it would scroll away with
  // the document instead of holding the tile edge.
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col">
      <MobileDrawerVisibleTilePaintReporter ready={editor !== null} />
      <CollabTileBodySyncStrip
        artifactId={node.id}
        heldSource={heldSource}
        testId={testId}
      />
      <ArtifactHeadingMinimapMount
        editor={editor}
        node={node}
        refreshRef={headingMinimapRefreshRef}
        scroller={scrollContainer}
      />
      <div
        ref={setScrollContainerRef}
        data-testid={testId}
        data-node-id={node.id}
        data-artifact-body-scroll=""
        className={cn(
          "flex h-full min-h-0 flex-col overflow-y-auto px-6 py-8",
          // On a phone a wide table scrolls in its own box, so a finger moving
          // down the page does not slide all of it sideways. Held sideways, the
          // margins leave the height to the text.
          dock !== null &&
            "short-landscape:py-2 [&_.tableWrapper]:my-3 [&_.tableWrapper]:overflow-x-auto [&_.tableWrapper>table]:my-0",
        )}
        onScroll={onScroll}
      >
        <div
          className={cn(
            "mx-auto flex w-full flex-col gap-4",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          <div className="tc-editor-surface">
            <div
              className="tc-editor-body"
              {...artifactPasteHandlers(
                editable,
                artifactImagePaste.supported ? artifactImagePaste.paste : null,
                canInsertImage,
                { editor, epicId },
              )}
            >
              {editor !== null && isMarkdownArtifactKind(node.type) ? (
                <ArtifactFindAdapterRegistration editor={editor} node={node} />
              ) : null}
              <ArtifactAttachmentScopeContext.Provider
                value={artifactAttachmentScope}
              >
                <ArtifactImageRetryProvider
                  artifactId={node.id}
                  fragment={fragment}
                >
                  <EditorFocusBoundary
                    editor={editor}
                    handover={focusHandover}
                    available={focusAvailable}
                  >
                    <EditorContent editor={editor} />
                  </EditorFocusBoundary>
                </ArtifactImageRetryProvider>
              </ArtifactAttachmentScopeContext.Provider>
            </div>
            {editor !== null ? (
              <ArtifactToolbar
                editor={editor}
                className={undefined}
                scrollTarget={scrollContainer}
                commentAction={commentAction}
                sendToAction={sendToAction}
                suppressBubbleMenu={selectionSurfaceOpen}
                dock={dock}
              />
            ) : null}
          </div>
          {isMarkdownArtifactKind(node.type) ? (
            <div inert={blockChrome}>
              <ArtifactChildIndex
                epicId={epicId}
                parentId={node.id}
                viewTabId={viewTabId}
                hostId={node.hostId}
              />
            </div>
          ) : null}
        </div>
        <CommentSurfaces
          editor={editor}
          artifactType={commentArtifactKind}
          commentsSupported={commentsSupported}
          canDraftComment={canDraftComment}
          canShowDraft={canShowDraft}
          preserveDraft={preserveDraftDuringMove}
          draft={{
            epicId,
            hostClient: tabHostClient,
            artifactId: node.id,
            tileId,
            onCreated: activateThread,
            canUseServer: canUseComments,
            canSubmit: mayUseComments,
          }}
          hover={{
            blocked: !canNavigate,
            canInteract: canNavigateNow,
            epicId,
            hostClient: tabHostClient,
            artifactId: node.id,
            laneThreads,
            laneDroppedAt,
            resolvedThreadIds,
            onActivateThread,
          }}
        />
        {editor !== null ? (
          <ArtifactLinkPopover
            editor={editor}
            editable={editable}
            scrollContainer={scrollContainer}
            openLink={openArtifactLink}
            onOpenChange={setLinkPopoverOpen}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * The editor stays live while the host syncs its local copy or reconnects.
 * Use a separately subscribed overlay without pointer events so the editor
 * stays mounted and usable. Stop animation after LINK_DOWN_ESCALATION_MS
 * because a paused sync can wait indefinitely for credentials.
 *
 * Keep sync text screen-reader-only because the history button occupies
 * the corner. A bar cannot explain unsaved edits, so replace the sync
 * label with a visible warning below the bar in that case.
 */
function CollabTileBodySyncStrip(props: {
  readonly artifactId: string;
  readonly heldSource: OpenEpicStoreHandle | undefined;
  readonly testId: string;
}) {
  const peerSyncing = useEpicArtifactBodySyncing(props.artifactId);
  const handle = useOpenEpicHandle();
  const attachmentReconnecting = useStore(handle.store, (state) =>
    state.isArtifactBodyReconnecting(props.artifactId),
  );
  const reconnecting = props.heldSource !== undefined || attachmentReconnecting;
  const unsaved = useUnsavedSinceDrop(
    props.artifactId,
    props.heldSource,
    reconnecting,
  );
  const syncing = reconnecting || peerSyncing || unsaved;
  const escalated = useLoadDeadline(
    syncing ? props.artifactId : null,
    LINK_DOWN_ESCALATION_MS,
  );
  const readingWidth = useReadingWidthStyle();
  if (!syncing) return null;
  return (
    <div
      data-testid={`${props.testId}-body-syncing`}
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 top-0 z-10"
    >
      <SyncingSweepBar
        settled={escalated}
        testId={`${props.testId}-body-syncing-bar`}
        className={undefined}
      />
      {unsaved ? (
        <div className="px-6">
          <div
            className={cn("mx-auto w-full pt-1 pr-8", readingWidth.className)}
            style={{ maxWidth: readingWidth.maxWidth }}
          >
            <span className="inline-block bg-canvas text-ui-sm text-muted-foreground">
              Your latest changes aren&apos;t saved yet.
            </span>
          </div>
        </div>
      ) : (
        <span
          data-testid={`${props.testId}-body-syncing-label`}
          className="sr-only"
        >
          {reconnecting
            ? collabTileNotice("retrying", false, true, true)
            : streamSyncingLabel(escalated)}
        </span>
      )}
    </div>
  );
}

/**
 * Edits kept from an earlier run are normally back in the page as it opens.
 * Only those that take longer are worth a line.
 */
const HELD_EDITS_LINE_DELAY_MS = 1_000;

/**
 * Whether to say that typed words aren't saved: once a drop has lasted
 * `CLOUD_LINK_GRACE_MS`, or while edits kept on the device wait to be put back
 * in the page, and then until the server has confirmed the words, also when
 * the connection is back or the edits are in the page before that.
 */
function useUnsavedSinceDrop(
  artifactId: string,
  heldSource: OpenEpicStoreHandle | undefined,
  reconnecting: boolean,
): boolean {
  const unsaved = useEpicArtifactBodyUnsaved(artifactId, heldSource);
  const longDrop = useLoadDeadline(
    reconnecting ? artifactId : null,
    CLOUD_LINK_GRACE_MS,
  );
  const heldEditsWait = useHasWaitingHeldEdits(useOpenEpicId(), artifactId);
  const longWait = useLoadDeadline(
    heldEditsWait ? artifactId : null,
    HELD_EDITS_LINE_DELAY_MS,
  );
  const [saidFor, setSaidFor] = useState<string | null>(null);
  const say = longWait || (unsaved && (longDrop || saidFor === artifactId));
  const next = say ? artifactId : null;
  if (next !== saidFor) setSaidFor(next);
  return say;
}

/**
 * Keep outline eligibility separate to limit editor complexity. Only
 * markdown artifacts get outlines. Desktop can unmount a hidden rail, but
 * the mobile tile bar needs its outline registration even when hidden.
 */
function ArtifactHeadingMinimapMount(props: {
  readonly editor: Editor | null;
  readonly node: EpicNodeRef;
  readonly refreshRef: RefObject<() => void>;
  readonly scroller: HTMLElement | null;
}) {
  const minimapShown = useRegionShown("minimap");
  const minimapSide = useArrangementValue("minimapSide");
  const isMobileViewport = useIsMobileViewport();
  if (
    props.editor === null ||
    !isMarkdownArtifactKind(props.node.type) ||
    (!minimapShown && !isMobileViewport)
  ) {
    return null;
  }
  return (
    <ArtifactHeadingMinimap
      editor={props.editor}
      refreshRef={props.refreshRef}
      scroller={props.scroller}
      shown={minimapShown}
      side={minimapSide}
    />
  );
}

/**
 * Comment drafts and the link popover take over the selection. Hide the
 * bubble bar and stop repositioning it together. Sharing the predicate
 * also keeps the editor within its complexity limit.
 */
function isSelectionSurfaceOpen(input: {
  readonly ownedDraftRange: {
    readonly from: number;
    readonly to: number;
  } | null;
  readonly linkPopoverOpen: boolean;
}): boolean {
  return input.ownedDraftRange !== null || input.linkPopoverOpen;
}

function ArtifactFindAdapterRegistration(props: {
  readonly editor: Editor;
  readonly node: EpicNodeRef;
}) {
  const { editor, node } = props;
  const adapter = useMemo(
    () =>
      createArtifactEditorFindAdapter({
        editor,
        tileInstanceId: node.instanceId,
        tileKind: node.type,
        activeUnitId: node.id,
      }),
    [editor, node.id, node.instanceId, node.type],
  );
  useRegisterTileFindAdapter(adapter);
  return null;
}
