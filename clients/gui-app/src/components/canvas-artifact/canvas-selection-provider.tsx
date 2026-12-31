import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useQueryClient } from "@tanstack/react-query";
import {
  AnchoredDraftPopover,
  type AnchoredDraftTidInsertion,
} from "@/components/comments/anchored-draft-popover";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useFrameCommentsEnabled } from "@/hooks/comments/use-frame-comments-enabled";
import {
  focusOpenDraft,
  ownsAnchoredDraft,
  useAnchoredDraftStore,
  takeDraftTurn,
  yieldOpenDraft,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import {
  followInsertedIds,
  noteServedRevision,
  showBoardFiles,
} from "@/lib/comments/board-file-order";
import { openingIn, watchReader } from "@/lib/comments/comment-editor-registry";
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { fullscreenSurface } from "@/lib/sandbox/overlay-owner";
import {
  CanvasCommentIndex,
  CanvasCommentPins,
  CanvasCommentPointPins,
  CanvasCommentsControl,
} from "./canvas-comments";
import { useHtmlCommentedSurface } from "./canvas-commented-surface";
import { commentedElementGuard } from "./commented-element-now";
import { commentedOnPage, useCommentedInPage } from "./commented-in-page";
import { CanvasCommentedSpotProvider } from "./canvas-commented-spot-provider";
import { CanvasNoteOutline } from "./canvas-outlines";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { takesEscape } from "@/stores/active-tile-owner";
import type { CanvasSelection } from "./canvas-selection-store";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type {
  CanvasPageError,
  CanvasElementLocator,
} from "@/lib/sandbox/canvas-bridge";
import {
  canvasQueryKeys,
  canvasSourceAuthority,
} from "@/lib/query-keys/canvas-query-keys";
import {
  boardTextAfter,
  type CanvasBoardDocument,
} from "./canvas-board-document";
import { frameLocator } from "./canvas-element-locator";
import { CanvasFrameEventsContext } from "./canvas-surface-context";
import type { CanvasFrameEvents } from "./canvas-frame";
import {
  adoptedFrameText,
  boardOutlineShown,
  CanvasFrameRegistry,
  isBoardOnShow,
} from "./canvas-frame-registry";
import { CanvasEditingOverlay } from "./canvas-editing-overlay";
import { CanvasTextUndo } from "./canvas-text-undo";
import { FailedCommentToasts } from "./failed-comment-toasts";
import { isBehindSavedText } from "./adopt-saved-text";
import { createElementStamper } from "./element-stamper";
import { LiveBoardRevisions } from "./live-board-revisions";
import {
  isCanvasBoardRoot,
  sameCanvasElement,
  useCanvasSelectionStore,
} from "./canvas-selection-store";
import {
  CanvasAnnotationAction,
  type CanvasAnnotationScope,
} from "./canvas-annotation-action";

/**
 * The selection owners whose pane has focus, each with the tile it is in. Every
 * one of them hears each Escape, and of those it is for, the one that made the
 * window's selection is the one to clear it. Each owner is in it only while its
 * Escape listener is attached with its pane focused: the listener's effect
 * removes it when the pane loses focus and when the provider unmounts.
 */
const focusedSelectionOwners = new Map<symbol, string | null>();

/**
 * What a comment goes on, or a press lets go of it: the boards and the canvas
 * around them, or an html page. The controls beside and over it are not.
 */
const PAGE = "iframe, .react-flow, [data-canvas-drawing-layer]";

/**
 * The element a comment is on, on the page as this view now shows it. `null`
 * for a drawn item, which draws its own outline, and where the view cannot tell
 * it from another, as on a page it does not show or another artifact's.
 */
function commentedElement(
  draft: AnchoredCommentDraft,
  view: {
    readonly artifactId: string;
    readonly registry: CanvasFrameRegistry;
  },
): CanvasSelection | null {
  const { artifactId, selection } = draft;
  if (selection === null) return null;
  const page =
    artifactId === view.artifactId
      ? view.registry.get(selection.boardPath)
      : { sha256: null };
  return commentedOnPage(draft, page);
}

/**
 * Copies the text selected in a board. The selection is painted over the
 * board, not made in the app's own page, so the browser finds nothing to copy.
 */
function copySelectedText(
  event: ClipboardEvent<HTMLElement>,
  {
    artifactId,
    registry,
  }: { readonly artifactId: string; readonly registry: CanvasFrameRegistry },
): void {
  if (
    event.target instanceof Element &&
    event.target.closest("input,textarea,[contenteditable=true]")
  )
    return;
  const { selection } = useCanvasSelectionStore.getState();
  if (
    selection?.artifactId !== artifactId ||
    selection.textRange === null ||
    !isBoardOnShow(registry, selection.boardPath)
  )
    return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", selection.textRange.quote);
}

export function CanvasSelectionProvider(
  props: CanvasAnnotationScope & {
    readonly children: ReactNode;
    readonly draftOwner: string;
    readonly commentCardId?: string;
    readonly viewOnly?: boolean;
  },
) {
  const { epicId, artifactId, artifactTitle, artifactType, hostId, viewTabId } =
    props;
  const scope = useMemo(
    () => ({
      epicId,
      artifactId,
      artifactTitle,
      artifactType,
      hostId,
      viewTabId,
    }),
    [epicId, artifactId, artifactTitle, artifactType, hostId, viewTabId],
  );
  const owner = useMemo(
    () => ({ tileId: props.draftOwner, commentCardId: props.commentCardId }),
    [props.draftOwner, props.commentCardId],
  );
  const parent = useContext(CanvasFrameEventsContext);
  const root = useRef<HTMLDivElement | null>(null);
  /** The tile this view is in. A split task shows several at once. */
  const tileInstanceId = useContext(TileFindContext)?.tileInstanceId ?? null;
  const [registry] = useState(() => new CanvasFrameRegistry());
  // Comments belong to the task session. This layer also mounts inside a chat
  // tile (an HTML artifact row), whose tab host is the chat's computer for
  // life; in a task-record tile the session's host is the tile's own.
  const hostClient = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const paneFocused = usePaneFocused();
  const commentsEnabled = useFrameCommentsEnabled();
  const [commentMessage, setCommentMessage] = useState<string | null>(null);
  const openComment = useCallback(
    async (selection: CanvasSelection): Promise<void> => {
      if (!commentsEnabled) return;
      const entry = registry.get(selection.boardPath);
      if (entry.bridge === null) return;
      const generation = useCanvasSelectionStore.getState().generation;
      await openFrameCommentDraft({
        epicId,
        ...owner,
        artifactType,
        selection,
        bridge: entry.bridge,
        board: entry,
        registry,
        queryClient,
        isCurrent: () => {
          const { bridge, sha256 } = registry.get(selection.boardPath);
          return (
            bridge === entry.bridge &&
            sha256 !== null &&
            followInsertedIds(selection, sha256) !== null &&
            // Its board can be out of sight by now: a teammate moved it, or the
            // reader went back to the comment they have open.
            isBoardOnShow(registry, selection.boardPath) &&
            useCanvasSelectionStore.getState().generation === generation
          );
        },
      })
        .then(setCommentMessage)
        .catch(() =>
          setCommentMessage("The page changed. Select the element again."),
        );
    },
    [commentsEnabled, registry, epicId, artifactType, owner, queryClient],
  );
  const [selectionOwner] = useState(() => Symbol("canvas-selection"));
  const [revisions] = useState(() => new LiveBoardRevisions(registry));
  useEffect(() => showBoardFiles(artifactId), [artifactId]);
  const [stamper] = useState(() =>
    createElementStamper({ registry, revisions, queryClient }),
  );
  // The document each board last filed, kept when the board is only taken off
  // the registry: a card that shows an older version files its page nowhere,
  // but the page is still there. One bridge serves every page of an html
  // artifact, so the generation says which of them this path filed.
  const filedDocuments = useRef(
    new Map<
      string,
      { readonly bridge: SandboxBridgeHost; readonly generation: number | null }
    >(),
  );
  const adoptInsertedTid = useCallback(
    async (insertion: AnchoredDraftTidInsertion): Promise<void> => {
      const entry = registry.get(insertion.boardPath);
      if (entry.bridge === null || entry.sha256 !== insertion.sha256Before)
        return;
      const generation = entry.bridge.servedDocumentGeneration();
      const stamped = await entry.bridge
        .stampTid({
          marker: insertion.marker,
          tagName: insertion.tagName,
          tid: insertion.tid,
        })
        .catch(() => false);
      if (!stamped) return;
      // Later markers in the live document move with the inserted attribute,
      // so a second comment on this board still locates its element. Every
      // shift must land; a document that lost one cannot claim the revision.
      for (const splice of insertion.splices) {
        const shifted = await entry.bridge
          .shiftMarkers({
            at: splice.start,
            delta: splice.replacement.length - (splice.end - splice.start),
          })
          .catch(() => false);
        if (!shifted) return;
      }
      // The pins and the comment list see the new id as the box closes,
      // rather than once the host has reported the new file and it has been
      // read. A board adopting a second id before that builds on the first.
      const beforeText =
        adoptedFrameText(entry) ??
        queryClient.getQueryData<CanvasBoardDocument>(
          canvasQueryKeys.source(
            artifactId,
            insertion.boardPath,
            insertion.sha256Before,
            entry.source,
          ),
        )?.text ??
        null;
      const adoptedText =
        beforeText === null
          ? null
          : await boardTextAfter(beforeText, insertion);
      // Revalidate against the live frame: a replacement document that
      // mounted during the awaits above owns the registry now.
      const current = registry.get(insertion.boardPath);
      if (
        current.bridge !== entry.bridge ||
        entry.bridge.servedDocumentGeneration() !== generation ||
        current.sha256 !== insertion.sha256Before
      )
        return;
      revisions.adopt(insertion.boardPath, {
        sha256: insertion.sha256After,
        text: adoptedText,
        // Derived from text read under the frame's source: it stands only
        // while the board is read under the same authority.
        authority: canvasSourceAuthority(entry.source),
      });
    },
    [artifactId, queryClient, registry, revisions],
  );
  const keepInView = useCallback(
    (draft: AnchoredCommentDraft): void => {
      const commented = commentedElement(draft, { artifactId, registry });
      if (commented === null) return;
      const locator = frameLocator(commented.element);
      if (locator !== null)
        void registry
          .get(commented.boardPath)
          .bridge?.keepElementInView(locator);
    },
    [artifactId, registry],
  );
  /** The comment open here, of those that are being written. */
  const openDraft = useCallback(
    (
      drafts: Readonly<Record<string, AnchoredCommentDraft | undefined>>,
    ): AnchoredCommentDraft | null => {
      const draft = drafts[epicId];
      return ownsAnchoredDraft(draft, owner) && draft.artifactId === artifactId
        ? draft
        : null;
    },
    [epicId, owner, artifactId],
  );
  /**
   * Outlines what the comment open here is on. Losing the pane lets go of that,
   * and so does taking its page off, as with another page of the canvas.
   */
  const outlineCommented = useCallback((): void => {
    const draft = openDraft(useAnchoredDraftStore.getState().byEpicId);
    if (!paneFocused || draft === null || draft.elementLost === "page") return;
    const commented = commentedElement(draft, { artifactId, registry });
    if (commented === null || !boardOutlineShown(registry, commented.boardPath))
      return;
    // Its page is about to outline the element of what the reader opened: of an
    // attached comment in any mode, of a thread in comment mode.
    const opening = openingIn({ epicId, tileInstanceId });
    if (
      opening === "attached" ||
      (opening === "thread" && registry.view?.commenting === true)
    )
      return;
    const { selection, pendingPick, selectCommented } =
      useCanvasSelectionStore.getState();
    // What the reader has picked since keeps its outline.
    if (selection !== null || pendingPick !== null) return;
    selectCommented(selectionOwner, commented);
  }, [
    epicId,
    artifactId,
    registry,
    selectionOwner,
    tileInstanceId,
    openDraft,
    paneFocused,
  ]);
  const watchReaderHere = useCallback(
    () => watchReader({ epicId, viewTabId, tileInstanceId }),
    [epicId, viewTabId, tileInstanceId],
  );
  const commentedInPage = useCommentedInPage({
    registry,
    watchReader: watchReaderHere,
    onShown: outlineCommented,
    selection: useAnchoredDraftStore(
      ({ byEpicId }) => openDraft(byEpicId)?.selection ?? null,
    ),
    readDraft: () => openDraft(useAnchoredDraftStore.getState().byEpicId),
    // The next page of an html artifact stands in the same frame before this
    // one is taken off the registry. A board has a frame to itself.
    hasLeft: (path) => {
      const filed = filedDocuments.current.get(path);
      return (
        artifactType === "html" &&
        filed !== undefined &&
        filed.bridge.servedDocumentGeneration() !== filed.generation
      );
    },
    onLost: (isLost) => {
      const { byEpicId, updateDraft } = useAnchoredDraftStore.getState();
      const draft = openDraft(byEpicId);
      const elementLost = isLost ? "page" : undefined;
      if (draft === null || draft.elementLost === "save") return;
      if (draft.elementLost !== elementLost)
        updateDraft(epicId, draft.draftId, { elementLost });
    },
  });
  /** Out of the way of the comment's box, which stands at its element. */
  const centreCommented = useCallback(
    (draft: AnchoredCommentDraft): void => {
      const commented = commentedElement(draft, { artifactId, registry });
      if (commented === null) return;
      const locator = frameLocator(commented.element);
      if (locator !== null)
        void registry.get(commented.boardPath).bridge?.revealElement(locator);
    },
    [artifactId, registry],
  );
  const htmlSurface = useHtmlCommentedSurface({
    registry,
    watchReader: watchReaderHere,
    view: root,
    inPage: commentedInPage,
    draftId: useAnchoredDraftStore(
      ({ byEpicId }) => openDraft(byEpicId)?.draftId ?? null,
    ),
    bringIntoView: centreCommented,
  });
  const [errorAttachment, setErrorAttachment] = useState<{
    path: string;
    error: CanvasPageError;
  } | null>(null);
  const requestSequence = useRef(0);
  // A pick made while commenting opens a comment, not an edit, so leaving the
  // mode takes it away rather than leaving it selected under the edit bar.
  // What was picked before the mode began stays.
  const pickedWhileCommenting = useRef(false);
  const pick = useCallback(
    (path: string, point: { x: number; y: number }): void => {
      if (registry.view?.commenting)
        useCommentThreadsStore.getState().setActiveThread(epicId, null);
      const entry = registry.get(path);
      const bridge = entry.bridge;
      if (bridge === null || entry.sha256 === null) return;
      pickedWhileCommenting.current = registry.view?.commenting === true;
      const servedSha256 = entry.sha256;
      const sequence = ++requestSequence.current;
      // Held from the press: the page answers later, and a comment started in
      // any view meanwhile is the one that was asked for last.
      const holdsTurn = takeDraftTurn(epicId);
      const generation = useCanvasSelectionStore
        .getState()
        .beginPick(selectionOwner, artifactId, path);
      // From after this pick, which is an act of the reader itself.
      const hasActed = watchReaderHere();
      const keyboardAt = document.activeElement;
      const isLastPick = (): boolean =>
        sequence === requestSequence.current &&
        generation === useCanvasSelectionStore.getState().generation;
      const isLastAct = (): boolean =>
        isLastPick() && keyboardAt === document.activeElement;
      // The app takes the press, so the page would keep the text selected
      // before it, and report that text after its answer as if it were newer.
      void bridge.clearTextSelection();
      void bridge.hitTest(point).then((hit) => {
        const mounted = registry.get(path);
        if (
          sequence !== requestSequence.current ||
          mounted.bridge !== bridge ||
          mounted.sha256 === null
        )
          return;
        let selection: CanvasSelection | null = null;
        if (hit !== null && !isCanvasBoardRoot(hit)) {
          // The page can adopt an id between the press and its answer.
          selection = followInsertedIds(
            {
              artifactId,
              boardPath: path,
              page: entry.page,
              servedSha256,
              element: hit,
              textRange: null,
            },
            mounted.sha256,
          );
          if (selection === null) return;
        }
        useCanvasSelectionStore
          .getState()
          .completePick(selectionOwner, generation, selection);
        const openBefore = useAnchoredDraftStore.getState().byEpicId[epicId];
        // The store takes no pick that was let go of before the page answered.
        const isTaken =
          useCanvasSelectionStore.getState().selection === selection;
        if (
          selection !== null &&
          isTaken &&
          registry.view?.tool === "comment" &&
          holdsTurn()
        )
          void openComment(selection).then(() => {
            // The press took the keyboard to the board, and a box that was
            // open already, as for the same element, does not take it back.
            // The page can answer late, once the keyboard is wanted elsewhere.
            const draft = useAnchoredDraftStore.getState().byEpicId[epicId];
            if (draft === undefined) return;
            const isOwn = ownsAnchoredDraft(draft, owner);
            if (isOwn && isLastAct() && !hasActed()) focusOpenDraft(epicId);
            // The reader kept the comment they had open, so the outline goes
            // back to what that one is on.
            if (
              !isLastPick() ||
              draft.draftId !== openBefore?.draftId ||
              draft.selection !== openBefore.selection
            )
              return;
            const commented = commentedElement(draft, { artifactId, registry });
            const selected = useCanvasSelectionStore.getState();
            const isOutlined =
              commented !== null &&
              !hasActed() &&
              (!isOwn || boardOutlineShown(registry, commented.boardPath));
            // Another view's comment must not leave its outline to this view,
            // or closing that comment's box could not take it away.
            if (!isOutlined || !isOwn) selected.clear();
            if (isOutlined) selected.select(commented);
          });
      });
    },
    [
      artifactId,
      registry,
      watchReaderHere,
      selectionOwner,
      openComment,
      epicId,
      owner,
    ],
  );
  const retire = useCallback(
    (path: string): void => {
      registry.update(path, { retype: null });
      useCanvasSelectionStore.getState().retire(selectionOwner, path);
    },
    [registry, selectionOwner],
  );
  /** Lets go of the board element that is picked here, or still being picked. */
  const dropElement = useCallback((): void => {
    requestSequence.current += 1;
    const state = useCanvasSelectionStore.getState();
    state.retire(selectionOwner, null);
    if (state.selection?.artifactId === artifactId) state.clear();
  }, [artifactId, selectionOwner]);
  /**
   * The boards with an element that is picked, or being picked, and is this
   * view's to let go. Another view of the same artifact (a tile beside a chat
   * card) keeps the selection it made; a selection nobody owns, such as a
   * revealed comment's element, is this view's.
   */
  const boardsHeld = useCallback((): readonly string[] => {
    const {
      selection,
      selectionOwner: holder,
      pendingPick,
    } = useCanvasSelectionStore.getState();
    const boards: string[] = [];
    if (
      selection?.artifactId === artifactId &&
      (holder === selectionOwner || holder === null)
    )
      boards.push(selection.boardPath);
    if (pendingPick?.owner === selectionOwner)
      boards.push(pendingPick.boardPath);
    return boards;
  }, [artifactId, selectionOwner]);
  /** For an Escape, which is not spent on what is out of sight here. */
  const holdsElementOnShow = useCallback(
    (): boolean => boardsHeld().some((path) => isBoardOnShow(registry, path)),
    [boardsHeld, registry],
  );
  const escapeSelection = useCallback((): void => {
    registry.view?.setCommenting(false);
    requestSequence.current += 1;
    const hadElement = holdsElementOnShow();
    useCanvasSelectionStore.getState().retire(selectionOwner, null);
    const left = useCanvasSelectionStore.getState();
    if (
      left.selection?.artifactId === artifactId &&
      left.selectionOwner === null
    )
      left.clear();
    if (!hadElement) {
      registry.view?.clearNodeSelection();
      parent?.onBoardSelect?.(null);
    }
    setErrorAttachment(null);
  }, [artifactId, selectionOwner, holdsElementOnShow, registry, parent]);
  // Leaving comment mode settles this view's unsent comment the way Escape
  // does: typed text is asked about, and kept along with the mode if the
  // person says so; an empty box just closes.
  const leaveCommentMode = useCallback((): boolean => {
    const draft = useAnchoredDraftStore.getState().byEpicId[epicId];
    if (ownsAnchoredDraft(draft, owner)) {
      if (!yieldOpenDraft(epicId, false)) return false;
      useAnchoredDraftStore.getState().clearDraft(epicId, draft.draftId);
    }
    if (pickedWhileCommenting.current) {
      pickedWhileCommenting.current = false;
      const state = useCanvasSelectionStore.getState();
      requestSequence.current += 1;
      state.retire(selectionOwner, null);
      const left = useCanvasSelectionStore.getState();
      if (
        left.selection?.artifactId === artifactId &&
        left.selectionOwner === null
      )
        left.clear();
    }
    return true;
  }, [epicId, owner, artifactId, selectionOwner]);
  const events = useMemo<CanvasFrameEvents>(
    () => ({
      ...parent,
      commentsEnabled,
      commentedInPage,
      onCanvasView: (view) => {
        // The Comments control turns the mode off through the view, so it
        // passes the same gate as the canvas's own keys.
        const gated =
          view === null
            ? null
            : {
                ...view,
                setCommenting: (enabled: boolean): void => {
                  if (!enabled && view.commenting && !leaveCommentMode())
                    return;
                  view.setCommenting(enabled);
                },
              };
        registry.setView(gated);
        parent?.onCanvasView?.(gated);
      },
      onLeaveCommentMode: leaveCommentMode,
      holdsElement: holdsElementOnShow,
      onPaneComment: (point) => {
        if (!commentsEnabled) return;
        const { byEpicId, setDraft } = useAnchoredDraftStore.getState();
        const current = byEpicId[epicId];
        // The same item clicked again, in whichever pane, keeps its comment,
        // which moves to the click with its box.
        const kept =
          point.on !== null &&
          current?.artifactId === artifactId &&
          current.anchor.kind === "canvas-point" &&
          current.anchor.noteId === point.on.noteId
            ? current
            : null;
        if (!yieldOpenDraft(epicId, kept !== null)) return;
        // The comment is on this spot now, so no element stays picked for it.
        dropElement();
        useCommentThreadsStore.getState().setActiveThread(epicId, null);
        const rect = { ...point.canvas, width: 0, height: 0 };
        const target = {
          anchor: {
            kind: "canvas-point",
            page: point.page,
            x: point.canvas.x,
            y: point.canvas.y,
            label: point.on?.quote ?? "Pinned on canvas",
            noteId: point.on?.noteId,
          },
          quotedText: point.on?.quote ?? "",
        } as const;
        if (kept !== null) {
          // A send with no answer yet is repeated as it was, from its own
          // `submissions`, or the comment could be saved twice.
          setDraft(epicId, { ...kept, ...owner, ...target, rect });
          focusOpenDraft(epicId);
          return;
        }
        setDraft(epicId, {
          draftId: crypto.randomUUID(),
          ...owner,
          artifactId,
          artifactType: "canvas",
          ...target,
          selection: null,
          retargeted: false,
          rect,
        });
      },
      renderCanvasPins: (page, viewport, notes, boards) => (
        <CanvasCommentPointPins
          scope={scope}
          registry={registry}
          page={page}
          viewport={viewport}
          notes={notes}
          boards={boards}
        />
      ),
      renderNoteOutline: (item) => (
        <CanvasNoteOutline
          {...item}
          epicId={epicId}
          artifactId={artifactId}
          owner={owner}
        />
      ),
      renderToolbarControls: (fullscreenBoard) =>
        commentsEnabled ? (
          <CanvasCommentsControl
            scope={scope}
            registry={registry}
            fullscreenBoard={fullscreenBoard}
          />
        ) : null,
      renderCommentDraft: (canvas) => (
        <AnchoredDraftPopover
          surface={canvas ?? htmlSurface}
          epicId={epicId}
          artifactId={artifactId}
          {...owner}
          hostClient={hostClient}
          isOnPage={(target) =>
            root.current?.contains(target) === true &&
            target.closest(PAGE) !== null
          }
          onCreated={() => undefined}
          onClosed={(yielded) => {
            // The outline shows what the box is about, so it goes with it. A
            // box that yields to another pick leaves that pick its outline.
            if (
              !yielded &&
              registry.view?.commenting === true &&
              boardsHeld().length > 0
            )
              dropElement();
          }}
          onTidInserted={adoptInsertedTid}
          stamper={stamper}
          keepInView={keepInView}
          captureFrameDocument={(path) => {
            const filed = filedDocuments.current.get(path);
            if (filed === undefined) return () => false;
            const { bridge } = filed;
            const listed = registry.get(path).bridge !== null;
            const live = bridge.servedDocumentGeneration();
            const generation = listed ? live : filed.generation;
            // A listed board that reloaded since it was filed, or a page
            // about to be taken off the list: only staying on the list tells
            // them apart.
            const mustStayListed = listed && live !== filed.generation;
            return () =>
              generation !== null &&
              filedDocuments.current.get(path)?.bridge === bridge &&
              bridge.servedDocumentGeneration() === generation &&
              (!mustStayListed || registry.get(path).bridge === bridge);
          }}
          sendToChat={{
            scope,
            frameFor: (path) => registry.get(path).frame,
            guardOf: (draft) => commentedElementGuard(registry, draft),
            authorityFor: (path) =>
              canvasSourceAuthority(registry.get(path).source),
          }}
        />
      ),
      renderTextUndo: (store) =>
        props.viewOnly === true ? null : (
          <CanvasTextUndo
            artifactId={artifactId}
            revisions={revisions}
            store={store}
          />
        ),
      sourceAdopted: (path, previousSha256, nextSha256) => {
        return revisions.hasAdopted(path, previousSha256, nextSha256);
      },
      isBehindSavedText: (path, source) =>
        isBehindSavedText(
          { revisions, queryClient },
          { artifactId, boardPath: path },
          source,
        ),
      onReloadable: (path, reload) => registry.addReload(path, reload),
      onSource: (path, source) => {
        const served =
          source?.kind === "artifact"
            ? source.manifest.files[source.entryPath]
            : undefined;
        if (served !== undefined)
          noteServedRevision({ artifactId, boardPath: path }, served.sha256);
        registry.update(path, { source });
        parent?.onSource?.(path, source);
      },
      onDoubleClick: (path, element) => {
        if (props.viewOnly === true || registry.view?.tool === "comment")
          return;
        const entry = registry.get(path);
        if (
          entry.bridge === null ||
          entry.sha256 === null ||
          isCanvasBoardRoot(element)
        )
          return;
        requestSequence.current += 1;
        const store = useCanvasSelectionStore.getState();
        const generation = store.beginPick(selectionOwner, artifactId, path);
        store.completePick(selectionOwner, generation, {
          artifactId,
          boardPath: path,
          page: entry.page,
          servedSha256: entry.sha256,
          element,
          textRange: null,
        });
        registry.update(path, {
          retype: {
            id: crypto.randomUUID(),
            generation: useCanvasSelectionStore.getState().generation,
            element,
            sha256: entry.sha256,
            bridge: entry.bridge,
          },
        });
        parent?.onDoubleClick?.(path, element);
      },
      onBridge: (path, bridge) => {
        // An adopted revision belongs to the live document that stamped it,
        // and a board losing its bridge has lost that document - even when
        // the same bridge comes back, as it does for an html artifact's next
        // page load.
        if (bridge === null) revisions.forget(path);
        else
          filedDocuments.current.set(path, {
            bridge,
            generation: bridge.servedDocumentGeneration(),
          });
        registry.update(path, { bridge, readyDocument: null });
        parent?.onBridge(path, bridge);
        const current = useCanvasSelectionStore.getState().selection;
        if (current?.artifactId !== artifactId || current.boardPath !== path)
          return;
        const tid = current.element.tid;
        if (tid === null) {
          if (bridge === null)
            useCanvasSelectionStore.getState().retire(selectionOwner, path);
          return;
        }
      },
      onStatus: (path, status) => {
        parent?.onStatus(path, status);
        // A board without its page can't carry a failed comment's pin.
        if (
          status === "ready" ||
          status === "unavailable" ||
          status === "crashed"
        )
          registry.setCrashed(path, status !== "ready");
        const bridge = registry.get(path).bridge;
        registry.update(path, {
          readyDocument:
            status === "ready" && bridge !== null
              ? bridge.servedDocumentGeneration()
              : null,
        });
        const current = useCanvasSelectionStore.getState().selection;
        if (
          status !== "ready" ||
          bridge === null ||
          current?.artifactId !== artifactId ||
          current.boardPath !== path
        )
          return;
        if (current.element.tid !== null)
          void bridge.setTextSelectionTarget({ tid: current.element.tid });
        else if (current.element.marker !== null)
          void bridge.setTextSelectionTarget({
            marker: current.element.marker,
          });
        const tid = current.element.tid;
        if (tid === null) return;
        const generation = useCanvasSelectionStore.getState().generation;
        void bridge
          .describeElement({ tid })
          .then((element) => {
            const selected = useCanvasSelectionStore.getState().selection;
            const mounted = registry.get(path);
            if (
              mounted.bridge !== bridge ||
              useCanvasSelectionStore.getState().generation !== generation ||
              selected?.artifactId !== artifactId ||
              selected.boardPath !== path ||
              selected.element.tid !== tid
            )
              return;
            if (element === null) {
              useCanvasSelectionStore.getState().clear();
              return;
            }
            if (mounted.sha256 !== null)
              useCanvasSelectionStore.getState().select({
                ...selected,
                servedSha256: mounted.sha256,
                element,
                textRange: null,
              });
          })
          .catch(() => {
            /* Preserve the durable tid while a replacement frame starts. */
          });
      },
      onFrame: (path, frame) => {
        registry.update(path, { frame });
        parent?.onFrame?.(path, frame);
      },
      onServedSource: (path, sha256) => {
        registry.update(path, { sha256: revisions.reach(path, sha256) });
        parent?.onServedSource?.(path, sha256);
      },
      onBoardPage: (path, page) => {
        registry.update(path, { page });
        parent?.onBoardPage?.(path, page);
      },
      onBoardSelect: (path) => {
        const state = useCanvasSelectionStore.getState();
        const selection = state.selection;
        const picking =
          state.pendingPick?.owner === selectionOwner
            ? state.pendingPick
            : null;
        if (picking !== null && picking.boardPath === path) {
          // The click that picks an element also selects its board, so the
          // pick goes on; only another board's element is let go.
          if (selection !== null && selection.boardPath !== path)
            state.retire(selectionOwner, selection.boardPath);
        } else if (
          path === null ||
          picking !== null ||
          (selection?.artifactId === artifactId && selection.boardPath !== path)
        )
          dropElement();
        parent?.onBoardSelect?.(path);
      },
      onEditPointer: pick,
      onTextSelection: (path, range) => {
        useCanvasSelectionStore
          .getState()
          .setTextRange(artifactId, path, range);
        const { selection, pendingPick } = useCanvasSelectionStore.getState();
        const draft = useAnchoredDraftStore.getState().byEpicId[epicId];
        if (
          range !== null &&
          // A press lets go of the text selected before it, so what the page
          // reports before it has answered the press is older than the press.
          pendingPick === null &&
          selection?.artifactId === artifactId &&
          selection.boardPath === path &&
          sameCanvasElement(selection.element, range.element) &&
          (registry.view?.tool === "comment" || ownsAnchoredDraft(draft, owner))
        )
          void openComment(selection);
        parent?.onTextSelection?.(path, range);
      },
      onAddError: (path, error) => {
        setErrorAttachment({ path, error });
        parent?.onAddError?.(path, error);
      },
      renderOverlay: (path, editing) => (
        <>
          {editing ? (
            <CanvasEditingOverlay
              scope={scope}
              {...owner}
              boardPath={path}
              registry={registry}
              revisions={revisions}
              pointerInPage={artifactType === "html"}
              onPick={pick}
              onRetire={retire}
              onEscape={escapeSelection}
            />
          ) : null}
          <CanvasCommentPins
            scope={scope}
            boardPath={path}
            registry={registry}
          />
        </>
      ),
    }),
    [
      artifactId,
      artifactType,
      parent,
      pick,
      registry,
      retire,
      dropElement,
      escapeSelection,
      boardsHeld,
      holdsElementOnShow,
      leaveCommentMode,
      scope,
      selectionOwner,
      commentsEnabled,
      epicId,
      owner,
      openComment,
      adoptInsertedTid,
      revisions,
      stamper,
      keepInView,
      commentedInPage,
      htmlSurface,
      props.viewOnly,
      hostClient,
      queryClient,
    ],
  );
  useEffect(() => {
    let previousPath: string | null = null;
    let previousKey: string | null = null;
    const syncTextTarget = (): void => {
      const state = useCanvasSelectionStore.getState();
      const selected = state.selection;
      if (
        previousPath !== null &&
        (selected?.artifactId !== artifactId ||
          selected.boardPath !== previousPath)
      ) {
        void registry.get(previousPath).bridge?.setTextSelectionTarget(null);
        previousPath = null;
        previousKey = null;
      }
      if (selected?.artifactId !== artifactId) return;
      const mounted = registry.get(selected.boardPath);
      const key = `${selected.boardPath}:${mounted.sha256}:${selected.element.marker}:${selected.element.tid}`;
      if (previousKey === key) return;
      previousPath = selected.boardPath;
      previousKey = key;
      let target: CanvasElementLocator | null = null;
      if (selected.element.tid !== null) target = { tid: selected.element.tid };
      else if (selected.element.marker !== null)
        target = { marker: selected.element.marker };
      void mounted.bridge
        ?.setTextSelectionTarget(target)
        .then((accepted) => {
          if (!accepted) previousKey = null;
        })
        .catch(() => {
          previousKey = null;
        });
    };
    const unsubscribe = useCanvasSelectionStore.subscribe(syncTextTarget);
    const unsubscribeFrames = registry.subscribe(syncTextTarget);
    syncTextTarget();
    return () => {
      unsubscribe();
      unsubscribeFrames();
      if (previousPath !== null)
        void registry.get(previousPath).bridge?.setTextSelectionTarget(null);
    };
  }, [artifactId, registry]);
  useEffect(outlineCommented, [outlineCommented]);
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || !paneFocused)
        return;
      if (!takesEscape(tileInstanceId)) return;
      if (
        ownsAnchoredDraft(
          useAnchoredDraftStore.getState().byEpicId[epicId],
          owner,
        )
      )
        return;
      // A surface raised over the task owns the key, its draft included: a
      // view behind it, even one in the same pane, must not consume it first.
      const raised = fullscreenSurface();
      if (raised !== null && root.current?.contains(raised) !== true) return;
      // A view that keeps another's selection must not take the key from the
      // view that made it, when both hear it from one pane.
      const holder = useCanvasSelectionStore.getState().selectionOwner;
      if (raised === null && holder !== null && holder !== selectionOwner) {
        const holderTile = focusedSelectionOwners.get(holder);
        if (holderTile !== undefined && takesEscape(holderTile)) return;
      }
      escapeSelection();
      event.preventDefault();
    };
    if (paneFocused) focusedSelectionOwners.set(selectionOwner, tileInstanceId);
    window.addEventListener("keydown", escape);
    return () => {
      focusedSelectionOwners.delete(selectionOwner);
      requestSequence.current += 1;
      window.removeEventListener("keydown", escape);
      useCanvasSelectionStore.getState().retire(selectionOwner, null);
    };
  }, [
    selectionOwner,
    paneFocused,
    escapeSelection,
    epicId,
    owner,
    tileInstanceId,
  ]);
  return (
    <CanvasFrameEventsContext value={events}>
      <div
        ref={root}
        className="relative h-full w-full"
        onCopy={
          props.viewOnly === true || artifactType !== "canvas"
            ? undefined
            : (event) => copySelectedText(event, { artifactId, registry })
        }
      >
        <CanvasCommentedSpotProvider
          epicId={epicId}
          artifactId={artifactId}
          owner={owner}
        >
          {props.children}
        </CanvasCommentedSpotProvider>
        <CanvasCommentIndex
          scope={scope}
          registry={registry}
          draftOwner={owner}
        />
        <FailedCommentToasts scope={scope} registry={registry} />
        {commentMessage === null ? null : (
          <div
            role="status"
            className="absolute bottom-2 left-2 z-30 rounded-md border bg-popover p-2 text-ui-xs text-popover-foreground"
          >
            {commentMessage}
          </div>
        )}
        {errorAttachment === null ? null : (
          <div className="absolute right-2 top-2 z-30 flex max-w-full items-start gap-1 rounded-md border bg-popover p-2 text-popover-foreground shadow-sm">
            <div className="flex min-w-0 flex-col gap-2">
              <p className="max-w-80 truncate text-ui-xs">
                {errorAttachment.error.message}
              </p>
              <CanvasAnnotationAction
                key={`${errorAttachment.path}:${errorAttachment.error.message}:${errorAttachment.error.stack}`}
                scope={scope}
                captureRect={() => null}
                record={() => ({
                  kind: "browser-annotation",
                  annotationId: crypto.randomUUID(),
                  source: {
                    kind: "canvas",
                    artifactId,
                    artifactTitle,
                    boardPath: errorAttachment.path,
                    canvasPage: registry.get(errorAttachment.path).page,
                  },
                  capturedAt: Date.now(),
                  comment: [
                    errorAttachment.error.message,
                    errorAttachment.error.stack,
                  ]
                    .filter((line) => line !== null)
                    .join("\n"),
                  counts: { elements: 0, regions: 0, strokes: 0 },
                  elements: [],
                  imageFileName: null,
                  imageHash: null,
                  droppedElementCount: 0,
                })}
              />
            </div>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Dismiss error attachment"
              onClick={() => setErrorAttachment(null)}
            >
              <X />
            </Button>
          </div>
        )}
      </div>
    </CanvasFrameEventsContext>
  );
}
