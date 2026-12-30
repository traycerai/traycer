import {
  useActiveThreadId,
  useCommentThreadsStore,
} from "@/stores/comments/comment-threads-store";
import type { AnchoredDraftOwner } from "@/stores/comments/anchored-draft-store";
import { FrameCommentsToolbar } from "@/components/comments/frame-comments";
import {
  use,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import {
  queryOptions,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { MessageSquarePlus } from "lucide-react";
import { toast } from "sonner";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { boardSpot } from "@traycer/protocol/comments/canvas-comment-places";
import { useActivateCommentThread } from "@/hooks/comments/use-activate-comment-thread";
import { useFrameCommentThreads } from "@/hooks/comments/use-frame-comment-threads";
import { useFrameCommentsEnabled } from "@/hooks/comments/use-frame-comments-enabled";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { useIsActiveTileOwner } from "@/stores/active-tile-owner";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import {
  finishRevealedThread,
  isStillAt,
  registerCommentEditor,
  revealedThread,
  selectOpened,
  subscribeToReveals,
  type AttachedBoardReveal,
  type AttachedCommentPlace,
  type RevealedThread,
} from "@/lib/comments/comment-editor-registry";
import {
  deriveFrameCommentPositions,
  locateQuote,
} from "@/lib/comments/frame-comment-positions";
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import {
  PIN_STACK_STEP_REM,
  stackPinsOnOneSpot,
} from "@/lib/comments/stack-comment-pins";
import {
  canvasQueryKeys,
  canvasSourceAuthority,
} from "@/lib/query-keys/canvas-query-keys";
import {
  FrameCommentPins,
  type PlaceWithoutId,
} from "@/components/comments/frame-comment-pins";
import { PendingPinChip } from "@/components/comments/pending-comment-notice";
import {
  commentPinLabel,
  pendingCommentText,
} from "@/lib/comments/pending-comment-text";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import type { CanvasElementLocator } from "@/lib/sandbox/canvas-bridge";
import {
  readPendingComment,
  usePendingCommentStatuses,
} from "@/stores/comments/pending-comment-store";
import { cn } from "@/lib/utils";
import { CANVAS_UNSTRETCH_CLASS } from "./canvas-wheel";
import {
  orderFrameThreads,
  useOrderedFrameThreads,
  type OrderedFrameThread,
} from "@/components/comments/use-ordered-frame-threads";
import { ToolbarActionButton } from "@/editor-core/toolbar/toolbar-action-button";
import { COMMENT_OPENER } from "@/lib/comments/comment-opener";
import type { CanvasAnnotationScope } from "./canvas-annotation-action";
import { CanvasCommentedSpotContext } from "./canvas-commented-spot-context";
import {
  adoptedFrameText,
  boardPinsShown,
  isBoardOnShow,
  type CanvasCommentView,
  type CanvasFrameRegistry,
} from "./canvas-frame-registry";
import { notePinSpot } from "./canvas-geometry";
import { useTitleWidths, type TitleWidths } from "./canvas-title-fit";
import type {
  CanvasPoint,
  PlacedBoard,
  PlacedCanvasItems,
  PlacedNote,
} from "./canvas-model";
import { useAttachedCommentElement } from "./use-attached-comment-element";
import { useCanvasBoardDocument } from "./use-canvas-board-document";
import { readCanvasBoardDocument } from "./canvas-board-document";
import {
  isSelectedOnCanvas,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";

export function CanvasCommentAction(
  props: AnchoredDraftOwner & {
    readonly scope: CanvasAnnotationScope;
    readonly selection: CanvasSelection;
    readonly registry: CanvasFrameRegistry;
  },
) {
  const enabled = useFrameCommentsEnabled();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  if (!enabled) return null;
  return (
    <>
      <ToolbarActionButton
        {...COMMENT_OPENER}
        label="Comment"
        tooltip={null}
        className="tc-editor-toolbar-action"
        icon={<MessageSquarePlus className="size-4" aria-hidden="true" />}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          useCommentThreadsStore
            .getState()
            .setActiveThread(props.scope.epicId, null);
          // One draft for this element, and the canvas stays in select mode:
          // a button acts once, and the Comments toggle is what enters the
          // sticky mode.
          const entry = props.registry.get(props.selection.boardPath);
          if (entry.bridge === null) return;
          void openFrameCommentDraft({
            epicId: props.scope.epicId,
            tileId: props.tileId,
            commentCardId: props.commentCardId,
            artifactType: props.scope.artifactType,
            selection: props.selection,
            bridge: entry.bridge,
            board: entry,
            registry: props.registry,
            queryClient,
            isCurrent: () =>
              props.registry.get(props.selection.boardPath).bridge ===
                entry.bridge &&
              isBoardOnShow(props.registry, props.selection.boardPath) &&
              isSelectedOnCanvas(props.selection),
          })
            .then(setMessage)
            .catch(() =>
              setMessage("The page changed. Select the element again."),
            );
        }}
      />
      {message === null ? null : (
        <span role="status" className="text-ui-xs text-muted-foreground">
          {message}
        </span>
      )}
    </>
  );
}

/**
 * The board's text, or the text it last had while a newer one loads. A first
 * comment on an element writes the element's id into the board's file, and
 * the file is read again once the host reports it; until then the pins keep
 * drawing from the text they had. They are measured on the live frame, which
 * still has every element they mark, so they stay where they are instead of
 * vanishing for the reload. Only text read under the same authority
 * (`canvasSourceAuthority`) is kept.
 */
function useLastBoardText(
  text: string | null,
  authority: number | null,
): string | null {
  const [last, setLast] = useState({ text, authority });
  if (text !== null && (text !== last.text || authority !== last.authority))
    setLast({ text, authority });
  return text ?? (last.authority === authority ? last.text : null);
}

/**
 * Each board's text, or while it is read again the text it last had, so its
 * comments keep their places in the list meanwhile rather than moving to the
 * end. A changed query key starts a fresh query
 * with no data, so the last text is kept here, by path and only within one
 * artifact and one authority (`canvasSourceAuthority`).
 */
function useLastBoardTexts(
  artifactId: string,
  authority: number | null,
  loaded: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const [last, setLast] = useState({ artifactId, authority, texts: loaded });
  const kept =
    last.artifactId === artifactId && last.authority === authority
      ? last.texts
      : new Map<string, string>();
  const texts = new Map([...kept, ...loaded]);
  if (
    last.artifactId !== artifactId ||
    last.authority !== authority ||
    [...loaded].some(([path, text]) => kept.get(path) !== text)
  )
    setLast({ artifactId, authority, texts });
  return texts;
}

export function CanvasCommentPins(props: {
  readonly scope: CanvasAnnotationScope;
  readonly boardPath: string;
  readonly registry: CanvasFrameRegistry;
}) {
  const entry = useSyncExternalStore(props.registry.subscribe, () =>
    props.registry.get(props.boardPath),
  );
  const allThreads = useFrameCommentThreads(
    props.scope.epicId,
    props.scope.artifactId,
    props.scope.artifactType,
  );
  const threads = useMemo(
    () =>
      allThreads?.filter(
        (thread) => thread.data.artboard === props.boardPath,
      ) ?? [],
    [allThreads, props.boardPath],
  );
  const document = useCanvasBoardDocument(
    props.scope.artifactId,
    props.boardPath,
    props.registry,
    threads.length > 0,
  );
  const lastBoardText = useLastBoardText(
    document.data?.text ?? null,
    canvasSourceAuthority(entry.source),
  );
  const text = adoptedFrameText(entry) ?? lastBoardText;
  const ordered = useOrderedFrameThreads(
    props.scope.epicId,
    props.scope.artifactId,
    props.scope.artifactType,
  );
  const tileInstanceId = useContext(TileFindContext)?.tileInstanceId ?? null;
  const activate = useActivateCommentThread({ ...props.scope, tileInstanceId });
  const shown = useSyncExternalStore(props.registry.subscribe, () =>
    boardPinsShown(props.registry.view, props.boardPath),
  );
  const activeThreadId = useActiveThreadId(props.scope.epicId);
  const activeThread = threads.find(
    (thread) => thread.threadId === activeThreadId,
  );
  const isOpenHere = activeThread !== undefined;
  const targetId = activeThread?.data.elementId;
  const revealed = useSyncExternalStore(subscribeToReveals, () =>
    revealedThread(props.scope.epicId),
  );
  // Depend on the board fields the reveal reads, not the registry's whole
  // entry object: geometry updates rebuild that object on every size or
  // frame change and must not re-run the reveal.
  const { bridge, readyDocument, crashed } = entry;
  const served = entry.sha256 !== null;
  const { registry, boardPath } = props;
  const source = useMemo(
    () => (text === null ? null : registry.parsedText(boardPath, text)),
    [registry, boardPath, text],
  );
  const { epicId } = props.scope;
  const sourceSha256 = document.data?.sha256 ?? null;
  // The page on show can be read later than the board's text, or before it.
  const canLookForPlace =
    targetId !== undefined ||
    (source !== null && sourceSha256 === entry.sha256);
  // A pending comment knows its element's place while the page is still the
  // one it was picked in, as after a failed save. A quote is looked up in the
  // text of the page that is on show, and in no other.
  const locateWithoutId = useCallback(
    (threadId: string): PlaceWithoutId | null => {
      const { sha256 } = registry.get(boardPath);
      if (sha256 === null) return null;
      const thread = threads.find(
        (candidate) => candidate.threadId === threadId,
      );
      const quote =
        source === null || sourceSha256 !== sha256 || thread === undefined
          ? null
          : locateQuote(source, thread);
      if (quote !== null) return { kind: "passage", passage: quote.place };
      const picked = readPendingComment(epicId, threadId)?.draft.selection;
      if (picked === undefined || picked === null) return null;
      const marker = followInsertedIds(picked, sha256)?.element.marker ?? null;
      return marker === null ? null : { kind: "element", marker };
    },
    [registry, boardPath, epicId, threads, source, sourceSha256],
  );
  const placeOf = useEffectEvent(locateWithoutId);
  const onScreen = useTileBodyVisible();
  const isStillHere = useEffectEvent(
    (opened: RevealedThread) => onScreen && isStillAt(opened),
  );
  const noteUnplaced = useCallback(
    (threadIds: readonly string[]): void =>
      registry.setUnplacedComments(boardPath, threadIds),
    [registry, boardPath],
  );
  // An opened thread brings its element into view in the tile that shows it,
  // once each time it is opened. A page that gives way to another before it has
  // answered leaves that to the next one, and one that fails ends it.
  // Comment mode also selects the element, which it draws as an outline;
  // outside comment mode a selection would raise the edit bar over the board,
  // so the opened pin's ring marks the spot instead.
  useEffect(() => {
    if (
      !shown ||
      !isOpenHere ||
      revealed === null ||
      revealed.threadId !== activeThreadId ||
      revealed.tileInstanceId !== tileInstanceId ||
      bridge === null
    )
      return;
    // The page before this one can have failed too.
    if (crashed && bridge.status !== "loading") finishRevealedThread(revealed);
    if (!canLookForPlace || readyDocument === null || !served) return;
    let active = true;
    const isPageOnShow = (): boolean => {
      const onShow = registry.get(boardPath);
      return onShow.bridge === bridge && onShow.readyDocument === readyDocument;
    };
    const isCurrent = (): boolean =>
      active && revealedThread(epicId) === revealed && isPageOnShow();
    /** What it brought into view, `null` for nothing. */
    const bringIntoView = async (): Promise<
      CanvasElementLocator | "quote" | null
    > => {
      if (targetId !== undefined) {
        const byId = { tid: targetId };
        if (await bridge.revealElement(byId)) return byId;
      }
      const place = isCurrent() ? placeOf(revealed.threadId) : null;
      if (place === null) return null;
      if (place.kind === "passage") {
        const box = await bridge.passageBox(place.passage, true);
        return box === null ? null : "quote";
      }
      const byPlace = { marker: place.marker };
      return (await bridge.revealElement(byPlace)) ? byPlace : null;
    };
    const select = async (locator: CanvasElementLocator): Promise<void> => {
      // The revision the page describes the element on.
      const { page, sha256 } = registry.get(boardPath);
      const { generation } = useCanvasSelectionStore.getState();
      // Opening the thread let go of what was selected then. The page can answer
      // much later, and must not take what the person does by now.
      const maySelect = (): boolean => {
        const now = useCanvasSelectionStore.getState();
        return (
          now.selection === null &&
          now.generation === generation &&
          registry.view?.commenting === true &&
          isPageOnShow() &&
          isStillHere(revealed)
        );
      };
      if (sha256 === null || !maySelect()) return;
      const element = await bridge.describeElement(locator);
      if (element === null || !maySelect()) return;
      useCanvasSelectionStore.getState().select({
        artifactId: props.scope.artifactId,
        boardPath,
        page,
        servedSha256: sha256,
        element,
        textRange: null,
      });
    };
    const showOpened = async (): Promise<void> => {
      const inView = await bringIntoView();
      if (inView === null ? !isCurrent() : !isPageOnShow()) return;
      if (!finishRevealedThread(revealed)) return;
      if (inView !== null && inView !== "quote")
        await selectOpened(revealed, () => select(inView));
    };
    void showOpened().catch(() => undefined);
    return () => {
      active = false;
    };
  }, [
    shown,
    isOpenHere,
    targetId,
    canLookForPlace,
    activeThreadId,
    revealed,
    bridge,
    readyDocument,
    crashed,
    served,
    registry,
    boardPath,
    tileInstanceId,
    epicId,
    props.scope.artifactId,
  ]);
  useAttachedCommentElement({
    epicId,
    artifactId: props.scope.artifactId,
    boardPath,
    registry,
    tileInstanceId,
    shown,
  });
  if (!shown) return null;
  return (
    <FrameCommentPins
      epicId={props.scope.epicId}
      artifactId={props.scope.artifactId}
      artifactType={props.scope.artifactType}
      ordered={ordered ?? []}
      threads={threads}
      source={source}
      bridge={entry.bridge}
      frame={entry.frame}
      locateWithoutId={locateWithoutId}
      onUnplaced={noteUnplaced}
      onActivate={activate}
    />
  );
}

interface CanvasPinPage extends PlacedCanvasItems {
  readonly page: string;
  readonly widths: TitleWidths | undefined;
}

/**
 * Where a thread's pin goes on the canvas page being shown, if it has one
 * there. A comment on a drawn item or a board is wherever that is now, and has
 * no pin once it is deleted.
 */
function canvasPinSpot(
  { data }: CommentThreadWire,
  { page, notes, boards, widths }: CanvasPinPage,
): CanvasPoint | null {
  if (data.anchorKind !== "canvas-point") return null;
  if (data.board !== undefined) {
    const placed = boards.get(data.board);
    return placed?.page === page ? boardSpot(placed.frame, data) : null;
  }
  if (data.noteId !== undefined) {
    const placed = notes.get(data.noteId);
    return placed === undefined
      ? null
      : notePinSpot(placed, widths?.get(placed.note));
  }
  return data.page === page && data.x !== undefined && data.y !== undefined
    ? { x: data.x, y: data.y }
    : null;
}

/**
 * The pins of a canvas page that are on no element of a board, each where it is
 * drawn. A resolved thread has one only while it is the open one.
 */
function canvasPins(
  ordered: readonly OrderedFrameThread[],
  openThreadId: string | null,
  shown: CanvasPinPage,
) {
  return stackPinsOnOneSpot(
    ordered.flatMap(({ thread, number }) => {
      const { threadId, resolved, data } = thread;
      if (resolved && threadId !== openThreadId) return [];
      const spot = canvasPinSpot(thread, shown);
      if (spot === null) return [];
      // A pin hangs left from its spot, over what it is on. Over a Text that
      // would hide the last letters, so there it stands after them.
      const after =
        data.noteId !== undefined &&
        shown.notes.get(data.noteId)?.note.type === "title";
      return [{ threadId, number, box: spot, after }];
    }),
  );
}

/**
 * The canvas-space pins on the page being shown, in either mode, except those
 * of a board being tried out (`boardPinsShown`). Full screen shows none of them
 * (`canvas-artifact-editor.tsx`).
 */
export function CanvasCommentPointPins(props: {
  readonly scope: CanvasAnnotationScope;
  readonly registry: CanvasFrameRegistry;
  readonly page: string;
  readonly viewport: {
    readonly x: number;
    readonly y: number;
    readonly zoom: number;
  };
  /** The page's drawn items, by id. */
  readonly notes: ReadonlyMap<string, PlacedNote>;
  /** The page's boards, by path. */
  readonly boards: ReadonlyMap<string, PlacedBoard>;
}) {
  const { scope, registry, page, viewport, notes, boards } = props;
  const view = useSyncExternalStore(registry.subscribe, () => registry.view);
  const ordered = useOrderedFrameThreads(
    scope.epicId,
    scope.artifactId,
    "canvas",
  );
  const tileInstanceId = useContext(TileFindContext)?.tileInstanceId ?? null;
  const activate = useActivateCommentThread({ ...scope, tileInstanceId });
  const activeThreadId = useActiveThreadId(scope.epicId);
  const pendingStatuses = usePendingCommentStatuses(
    scope.epicId,
    scope.artifactId,
  );
  const commented = use(CanvasCommentedSpotContext)?.anchor;
  const titles = useMemo(
    () =>
      (ordered ?? []).flatMap(({ thread }) => {
        const { data, resolved, threadId } = thread;
        if (
          (resolved && threadId !== activeThreadId) ||
          data.anchorKind !== "canvas-point" ||
          data.noteId === undefined
        )
          return [];
        const note = notes.get(data.noteId)?.note;
        return note?.type === "title" ? [note] : [];
      }),
    [ordered, activeThreadId, notes],
  );
  const widths = useTitleWidths(titles);
  const pins = useMemo(() => {
    const shown = (ordered ?? []).filter(
      ({ thread: { data } }) =>
        data.board === undefined || boardPinsShown(view, data.board),
    );
    return canvasPins(shown, activeThreadId, { page, notes, boards, widths });
  }, [ordered, view, activeThreadId, page, notes, boards, widths]);
  return (
    <div
      // The stage clips the pins. Clipping here too would cut off a pin by
      // the edge while a zoom-out shrinks this box, so only a browser that
      // cannot clip the stage (iOS 15 has no `overflow: clip`) clips here.
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden supports-[overflow:clip]:overflow-visible"
      data-slot="canvas-point-pins"
    >
      {/* A comment being written on a blank spot, where its box is not beside
          the spot to show it. Every other target has an outline. */}
      {commented?.kind === "canvas-point" &&
      commented.noteId === undefined &&
      commented.page === page ? (
        <span
          aria-hidden="true"
          data-canvas-commented-spot=""
          className={cn(
            CANVAS_UNSTRETCH_CLASS,
            "absolute size-6 origin-top-right -translate-x-full scale-(--canvas-unstretch) rounded-full border border-primary bg-primary ring-2 ring-ring ring-offset-2",
          )}
          style={{
            left: commented.x * viewport.zoom + viewport.x,
            top: commented.y * viewport.zoom + viewport.y,
          }}
        />
      ) : null}
      {pins.map(({ threadId, number, box, after, stacked }) => {
        const status = pendingStatuses.get(threadId);
        return (
          <button
            key={threadId}
            type="button"
            data-comment-pin={threadId}
            aria-label={commentPinLabel(
              `Open comment ${number}`,
              pendingCommentText(status),
            )}
            className={cn(
              // Keeps its size through a zoom gesture, which stretches the
              // layer it is in.
              CANVAS_UNSTRETCH_CLASS,
              // A pin stacked under others drops below their shared spot, and is
              // unstretched about that spot, so the drop keeps its size too.
              "mt-(--canvas-pin-drop) origin-(--canvas-pin-spot)",
              "canvas-nopan touch-auto pointer-events-auto absolute flex size-6 scale-(--canvas-unstretch) items-center justify-center rounded-full border border-primary bg-primary text-xs font-medium text-primary-foreground shadow-sm",
              // Easier to hit with a finger than it looks, and no taller than
              // the gap to a pin stacked under it.
              "pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-1",
              !after && "-translate-x-full",
              // Above its neighbours, so its ring is not cut off by a pin
              // stacked on the same spot.
              activeThreadId === threadId &&
                "z-10 ring-2 ring-ring ring-offset-2",
              status?.state === "failed" &&
                "border-destructive bg-destructive text-destructive-foreground",
            )}
            style={
              {
                left: box.x * viewport.zoom + viewport.x,
                top: box.y * viewport.zoom + viewport.y,
                "--canvas-pin-drop": `${stacked * PIN_STACK_STEP_REM}rem`,
                "--canvas-pin-spot": `${after ? 0 : 100}% ${stacked * -PIN_STACK_STEP_REM}rem`,
              } as CSSProperties
            }
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              activate(threadId);
            }}
          >
            {number}
            <PendingPinChip
              threadId={threadId}
              status={status}
              side={after ? "right" : "left"}
            />
          </button>
        );
      })}
    </div>
  );
}

/** The page a comment on the canvas itself is on, with what it is on. */
function canvasPointPage(
  { data: { board, noteId, page } }: CommentThreadWire,
  view: CanvasCommentView,
): string | undefined {
  if (board !== undefined) return view.placedBoards.get(board)?.page;
  return noteId === undefined ? page : view.notePages.get(noteId);
}

/** Brings a comment on the canvas itself into view, if it has a pin there. */
function revealCanvasPoint(
  thread: CommentThreadWire,
  threads: readonly CommentThreadWire[],
  view: CanvasCommentView,
): boolean {
  const { threadId } = thread;
  const { board } = thread.data;
  const page = canvasPointPage(thread, view);
  if (page === undefined) return false;
  const pin = canvasPins(orderFrameThreads(threads), threadId, {
    page,
    ...view.placedOn(page),
    widths: undefined,
  }).find((candidate) => candidate.threadId === threadId);
  return pin !== undefined && view.revealCanvasPin(page, pin, board ?? null);
}

/** Brings the board or page an attached comment is on into view. */
function revealAttachedBoard(
  { boardPath, element }: AttachedCommentPlace,
  artifactType: CanvasAnnotationScope["artifactType"],
  view: CanvasCommentView,
): AttachedBoardReveal {
  if (!view.drawn.boards.includes(boardPath)) {
    toast.error(
      `This ${artifactType === "canvas" ? "board" : "page"} is no longer in the artifact`,
    );
    return "gone";
  }
  if (!view.revealBoard(boardPath)) return "waits";
  // Where nothing outlines the element otherwise, comment mode does.
  if (
    element !== null &&
    (view.play || view.playedBoard === boardPath || !view.outlinesSelection)
  )
    view.setCommenting(true);
  return "shown";
}

/** Includes unloaded boards: virtualization must not make their anchors missing. */
export function CanvasCommentIndex(props: {
  readonly scope: CanvasAnnotationScope;
  readonly registry: CanvasFrameRegistry;
  readonly draftOwner: AnchoredDraftOwner;
}) {
  const { scope, registry, draftOwner } = props;
  const view = useSyncExternalStore(registry.subscribe, () => registry.view);
  const adoptedTexts = useSyncExternalStore(
    registry.subscribe,
    registry.getAdoptedTexts,
  );
  const threads = useFrameCommentThreads(
    scope.epicId,
    scope.artifactId,
    scope.artifactType,
  );
  const focused = usePaneFocused();
  const tileInstanceId = useContext(TileFindContext)?.tileInstanceId ?? null;
  const inActiveTile = useIsActiveTileOwner(tileInstanceId);
  const isOnScreen = useTileBodyVisible();
  const paths = view?.order ?? [];
  const sources = paths.map((path) => view?.sourceForBoard(path) ?? null);
  // Every board of a view is read through one reader.
  const authority =
    sources
      .map((source) => canvasSourceAuthority(source))
      .find((token) => token !== null) ?? null;
  const queries = useQueries({
    queries: paths.map((path, index) => {
      const source = sources[index];
      const hash =
        source?.kind === "artifact" &&
        Object.hasOwn(source.manifest.files, source.entryPath)
          ? source.manifest.files[source.entryPath].sha256
          : null;
      return queryOptions({
        queryKey: canvasQueryKeys.source(scope.artifactId, path, hash, source),
        enabled:
          hash !== null &&
          threads?.some((thread) => thread.data.artboard === path) === true,
        staleTime: Infinity,
        retry: false,
        queryFn: ({ signal }: { signal: AbortSignal }) => {
          if (source === null) throw new Error("This artboard is unavailable.");
          return readCanvasBoardDocument(source, signal);
        },
      });
    }),
  });
  const texts = useLastBoardTexts(
    scope.artifactId,
    authority,
    new Map(
      paths.flatMap((path, index) => {
        const text = queries[index].data?.text;
        return text === undefined ? [] : [[path, text] as const];
      }),
    ),
  );
  const positions = deriveFrameCommentPositions(
    threads ?? [],
    paths.map((path, index) => {
      const { data, isError, isLoading } = queries[index];
      const current = adoptedTexts.get(path) ?? data?.text ?? null;
      const text = current ?? (isError ? null : (texts.get(path) ?? null));
      return {
        path,
        source: text === null ? null : registry.parsedText(path, text),
        reading: current === null && isLoading,
      };
    }),
    view?.notePages ?? new Map<string, string>(),
    view?.placedBoards ?? new Map<string, PlacedBoard>(),
  );
  // A surface with no view yet, or showing a page comments do not anchor to
  // (an older version), indexes nothing: what it would publish is the
  // anchors of a page that is not the one its threads live on.
  useEffect(() => {
    if (focused && view !== null)
      useAnchorPositionsStore
        .getState()
        .setForArtifact(scope.epicId, scope.artifactId, positions);
  }, [focused, view, scope.epicId, scope.artifactId, positions]);
  useEffect(() => {
    if (view === null) return;
    return registerCommentEditor({
      epicId: scope.epicId,
      artifactId: scope.artifactId,
      tileInstanceId,
      draftOwner,
      isActive: focused && inActiveTile,
      isOnScreen,
      reveal: (threadId) => {
        const thread = threads?.find(
          (candidate) => candidate.threadId === threadId,
        );
        if (threads === null || thread === undefined) return false;
        if (thread.data.anchorKind === "canvas-point")
          return revealCanvasPoint(thread, threads, view);
        if (thread.data.artboard === undefined) {
          if (
            useCanvasSelectionStore.getState().selection?.artifactId ===
            scope.artifactId
          )
            useCanvasSelectionStore.getState().clear();
          return true;
        }
        // Opening a thread leaves the mode as it was, except on a board being
        // tried out: its pins wait for comment mode, and someone who asked to
        // see a comment is no longer trying it out. A played document shows
        // the thread's board in its place, so any thread counts there.
        if (!view.revealBoard(thread.data.artboard)) return false;
        const turnsOn = view.play || view.playedBoard === thread.data.artboard;
        if (turnsOn) view.setCommenting(true);
        // Its page selects the thread's element there once it is ready.
        if (turnsOn || view.commenting)
          useCanvasSelectionStore.getState().clear();
        return "in-page";
      },
      revealAttached: (place) =>
        revealAttachedBoard(place, scope.artifactType, view),
    });
  }, [
    scope.epicId,
    scope.artifactId,
    scope.artifactType,
    tileInstanceId,
    draftOwner,
    focused,
    inActiveTile,
    isOnScreen,
    threads,
    view,
  ]);
  return null;
}

export function CanvasCommentsControl(props: {
  readonly scope: CanvasAnnotationScope;
  readonly registry: CanvasFrameRegistry;
  /** The board this control's full screen header shows, if it is in one. */
  readonly fullscreenBoard: string | null;
}) {
  const view = useSyncExternalStore(
    props.registry.subscribe,
    () => props.registry.view,
  );
  const threads = useFrameCommentThreads(
    props.scope.epicId,
    props.scope.artifactId,
    "canvas",
  );
  // Full screen hides the board's pins until comment mode is on, so the
  // button says how much feedback is waiting there.
  const hidden = view?.commenting === true ? null : props.fullscreenBoard;
  const openCount =
    hidden === null
      ? 0
      : (threads?.filter(
          (thread) => !thread.resolved && thread.data.artboard === hidden,
        ).length ?? 0);
  return (
    <FrameCommentsToolbar
      active={view?.commenting === true}
      openCount={openCount}
      onToggle={() => view?.setCommenting(!view.commenting)}
    />
  );
}
