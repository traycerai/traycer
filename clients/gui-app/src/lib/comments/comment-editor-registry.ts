import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { CanvasElementCapture } from "@traycer/protocol/persistence/epic/messages";
import {
  subscribeToCanvasPicks,
  useCanvasSelectionStore,
} from "@/components/canvas-artifact/canvas-selection-store";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
  type MobileTileSelection,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { readMobileTwoTilesFit } from "@/hooks/ui/use-mobile-layout-form";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";
import {
  ownsAnchoredDraft,
  type AnchoredCommentDraft,
  type AnchoredDraftOwner,
} from "@/stores/comments/anchored-draft-store";
import {
  lastExplicitlyChosenTile,
  lastExplicitNestedFocusIntentSeq,
  subscribeExplicitNestedFocusIntents,
} from "@/lib/nested-focus-navigation-intent";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";

/**
 * `false` while the surface cannot show the thread, `"in-page"` once it has
 * turned to a page that still has to bring the thread's place into view.
 */
type ThreadReveal = boolean | "in-page";

/** What a comment attached to a message is on. */
export interface AttachedCommentPlace {
  /** The canvas's board or the artifact's page. */
  readonly boardPath: string;
  /** `null` for one on the board or page as a whole. */
  readonly element: CanvasElementCapture | null;
  /**
   * The revision of that file the comment was made on, `null` where this
   * device does not know it.
   */
  readonly servedSha256: string | null;
}

/**
 * What a surface did with an attached comment's board or page: brought it into
 * view, cannot yet, or said that the artifact no longer has it.
 */
export type AttachedBoardReveal = "shown" | "waits" | "gone";

interface RegisteredCommentEditor {
  readonly reveal: (threadId: string) => ThreadReveal;
  readonly revealAttached:
    | ((place: AttachedCommentPlace) => AttachedBoardReveal)
    | undefined;
  readonly tileInstanceId: string | null;
  readonly isActive: boolean;
  readonly isOnScreen: boolean;
  readonly draftOwner: AnchoredDraftOwner | undefined;
}

const editorsByArtifact = new Map<string, Set<RegisteredCommentEditor>>();

/** Where the place of an opened thread or attached comment is to be shown. */
export interface CommentThreadPlace {
  readonly epicId: string;
  readonly artifactId: string;
  readonly viewTabId: string;
  /**
   * The tile that shows it: the one whose pin or mark was pressed, or
   * {@link tileShowing} for a thread opened from elsewhere. `null` outside every
   * tile, where nothing is shown.
   */
  readonly tileInstanceId: string | null;
}

/**
 * Something opened whose place in the artifact is still to be shown. One tile
 * owes it, named as it was opened. It waits for that tile to be on screen and
 * ready, and ends once shown, once {@link isOver}, or once the person picks
 * something on a canvas instead.
 */
interface OwedReveal extends CommentThreadPlace {
  readonly tileInstanceId: string;
  /** The press that asked for it. */
  readonly press: symbol;
  /** The person's last choice of a tile in that view before this. */
  readonly chosenSeq: number;
}

interface PendingThread extends OwedReveal {
  readonly kind: "thread";
  readonly threadId: string;
}

interface PendingAttached extends OwedReveal {
  readonly kind: "attached";
  readonly place: AttachedCommentPlace;
  /** Its board or page is in view, and its element is still to be found. */
  readonly isBoardShown: boolean;
}

type PendingReveal = PendingThread | PendingAttached;

/** A press whose artifact is still being looked up. */
interface PendingLookUp extends ReaderPlace {
  readonly annotationId: string;
  readonly ends: AbortController;
  /** What the person had in front of them at the press. */
  readonly threadId: string | null;
  readonly activeTabId: string | null;
  readonly chosenSeq: number;
  /** The tile it was made in, and the one its artifact would open in or over. */
  readonly tiles: ReadonlyArray<string>;
  /** A phone's second tile, `null` for none. */
  readonly secondTile: string | null;
}

/** By task: what is opened later replaces the one before. */
const pendingReveals = new Map<string, PendingReveal>();
/** By task, and ended by whatever the person opens next. */
const pendingLookUps = new Map<string, PendingLookUp>();
/** By task, the last press, whatever became of it. */
const lastPresses = new Map<string, symbol>();
let unsubscribePending: (() => void) | null = null;
const surfaceListeners = new Set<() => void>();

/** A new one each time, also for the same thread in the same tile. */
export type RevealedThread = PendingThread;

/** By task, the opened thread a page of its tile still has to show. */
const revealedThreads = new Map<string, RevealedThread>();
const revealListeners = new Set<() => void>();

/**
 * What the page in that tile still has to bring into view. The first page that
 * can do so uses it up ({@link finishRevealedThread}), so no later one moves for
 * it. It also ends once the thread is closed or opened again, or once the person
 * picks something on a canvas.
 */
export function revealedThread(epicId: string): RevealedThread | null {
  return revealedThreads.get(epicId) ?? null;
}

/**
 * The page has brought it into view, has no place for it or has failed. `false`
 * for one that had ended before.
 */
export function finishRevealedThread(revealed: RevealedThread): boolean {
  if (revealedThreads.get(revealed.epicId) !== revealed) return false;
  retireRevealed(revealed.epicId);
  return true;
}

/** What is in view by now, and whose element its page has yet to describe. */
const beingSelected = new Set<RevealedThread | AwaitedAttachedComment>();

export async function selectOpened(
  opened: RevealedThread | AwaitedAttachedComment,
  select: () => Promise<void>,
): Promise<void> {
  beingSelected.add(opened);
  try {
    await select();
  } finally {
    beingSelected.delete(opened);
  }
}

/**
 * What was opened in that tile and its page still has to show or to select,
 * `null` for nothing. Until it has, what is selected there is not for a comment
 * being written to say.
 */
export function openingIn({
  epicId,
  tileInstanceId,
}: Pick<ReaderPlace, "epicId" | "tileInstanceId">):
  | PendingReveal["kind"]
  | null {
  const pending = pendingReveals.get(epicId);
  const opening = [
    pending?.kind === "attached" ? pending : undefined,
    revealedThreads.get(epicId),
    ...beingSelected,
  ].find(
    (opened) =>
      opened?.epicId === epicId && opened.tileInstanceId === tileInstanceId,
  );
  return opening?.kind ?? null;
}

/**
 * Whether nothing was opened or closed since, and the person is still at its
 * tile.
 */
export function isStillAt(
  shown: RevealedThread | AwaitedAttachedComment,
): boolean {
  return (
    lastPresses.get(shown.epicId) === shown.press &&
    isThreadUnchanged(shown) &&
    !wentToAnotherTile(shown)
  );
}

/** Hears {@link revealedThread} and {@link awaitedAttachedComment} change. */
export function subscribeToReveals(listener: () => void): () => void {
  revealListeners.add(listener);
  return () => revealListeners.delete(listener);
}

function revealsChanged(): void {
  for (const listener of revealListeners) listener();
}

/** Hears each surface that starts or stops showing an artifact. */
export function subscribeToCommentEditors(listener: () => void): () => void {
  surfaceListeners.add(listener);
  return () => surfaceListeners.delete(listener);
}
function surfacesChanged(): void {
  for (const listener of surfaceListeners) listener();
}

/**
 * The tile in front in that view, and the second of a phone that shows two. The
 * second counts also while the phone is turned and has no room for it. In a view
 * with no active pane, the first pane's is in front.
 */
function tilesOf(viewTabId: string): {
  readonly front: MobileTileSelection | null;
  readonly second: MobileTileSelection | null;
} {
  const { canvasByTabId, mobileSecondaryTileByTabId } =
    useEpicCanvasStore.getState();
  const canvas = canvasByTabId[viewTabId];
  if (canvas === undefined) return { front: null, second: null };
  const front = selectMobileTile(canvas);
  const second = selectMobileSecondaryTile(
    canvas,
    mobileSecondaryTileByTabId[viewTabId],
    front,
  );
  return { front, second };
}

/**
 * The tile that shows the artifact in that view: the one in front, or else the
 * second of a phone, which stays there when its artifact is opened again.
 */
export function tileShowing(
  viewTabId: string,
  artifactId: string,
): string | null {
  const { front, second } = tilesOf(viewTabId);
  const shown = [front, second].find((tile) => tile?.ref.id === artifactId);
  return shown?.ref.instanceId ?? null;
}

/** Which of the phone's tiles on screen that one is, `null` for neither. */
export function slotShowing(
  viewTabId: string,
  tileInstanceId: string | null,
): MobileTileSlot | null {
  if (tileInstanceId === null) return null;
  const { front, second } = tilesOf(viewTabId);
  if (front?.ref.instanceId === tileInstanceId) return "primary";
  return second?.ref.instanceId === tileInstanceId && readMobileTwoTilesFit()
    ? "secondary"
    : null;
}

/**
 * The phone's second tile while that is the one that shows the artifact, also
 * while the phone is turned.
 */
export function secondTileShowing(
  viewTabId: string,
  artifactId: string,
): string | null {
  const second = tilesOf(viewTabId).second?.ref.instanceId;
  return second !== undefined && tileShowing(viewTabId, artifactId) === second
    ? second
    : null;
}

/**
 * Whether the tile was a phone's second in `previous` and is on neither side
 * now: that side was closed or shows another tile.
 */
export function hasLeftSecondSide(
  previous: EpicCanvasStore,
  viewTabId: string,
  tileInstanceId: string,
): boolean {
  const held = previous.mobileSecondaryTileByTabId[viewTabId];
  if (held?.instanceId !== tileInstanceId) return false;
  const { front, second } = tilesOf(viewTabId);
  return (
    front?.ref.instanceId !== tileInstanceId &&
    second?.ref.instanceId !== tileInstanceId
  );
}

function isInView(viewTabId: string, tileInstanceId: string): boolean {
  const { canvasByTabId } = useEpicCanvasStore.getState();
  const root = canvasByTabId[viewTabId]?.root ?? null;
  return (
    root !== null &&
    collectPanes(root).some((pane) =>
      pane.tabInstanceIds.includes(tileInstanceId),
    )
  );
}

function openThreadId(epicId: string): string | null {
  return useCommentThreadsStore.getState().activeByEpicId[epicId] ?? null;
}

/**
 * Whether the thread is still the open one. None is open as an attached comment
 * starts to wait, so any thread open since is another.
 */
function isThreadUnchanged(pending: PendingReveal): boolean {
  const expected = pending.kind === "thread" ? pending.threadId : null;
  return openThreadId(pending.epicId) === expected;
}

/**
 * Whether the person went to another tile of the view since. A tile that comes
 * to the front by itself, as one can while a task loads, is no such choice, and
 * neither is choosing this tile again.
 */
function wentToAnotherTile({
  epicId,
  viewTabId,
  tileInstanceId,
  chosenSeq,
}: ReaderPlace & Pick<PendingReveal, "chosenSeq">): boolean {
  if (lastExplicitNestedFocusIntentSeq(epicId, viewTabId) <= chosenSeq)
    return false;
  const chosen = lastExplicitlyChosenTile(epicId, viewTabId);
  return chosen !== null && chosen.tileInstanceId !== tileInstanceId;
}

let turns = 0;

/**
 * An artifact shows another of its pages, or a canvas has started or stopped
 * playing a board, or opened or closed its full view.
 */
export function countTurn(): void {
  turns += 1;
}

type ReaderPlace = Pick<
  CommentThreadPlace,
  "epicId" | "viewTabId" | "tileInstanceId"
>;

/**
 * Tells, from now on, whether the reader has done something else since.
 *
 * The app gives a comment being written its outline back, its keyboard and,
 * after a press on its line, its place in view. Each can come late. So each is
 * given only where the reader is looking at that comment, and only if they have
 * done nothing since it was asked for: no pick, no thread or attached comment
 * opened and no page turned, not even one turned back by now. Another tile
 * counts while they are there: back at this one, or at its task, they look at
 * the comment again.
 * Moving or zooming the canvas does not count. And none of the three may count
 * as an act of the reader itself, or it would cancel what they did ask for.
 */
export function watchReader(place: ReaderPlace): () => boolean {
  const { picks } = useCanvasSelectionStore.getState();
  const before = { picks, press: lastPresses.get(place.epicId), turns };
  const chosenSeq = lastExplicitNestedFocusIntentSeq(
    place.epicId,
    place.viewTabId,
  );
  return () =>
    before.picks !== useCanvasSelectionStore.getState().picks ||
    before.press !== lastPresses.get(place.epicId) ||
    before.turns !== turns ||
    wentToAnotherTile({ ...place, chosenSeq });
}

/**
 * Whether the person opened another thread or closed this one, went to another
 * tile of the view, or the tile is gone.
 */
function isOver(pending: PendingReveal): boolean {
  return (
    !isThreadUnchanged(pending) ||
    !isInView(pending.viewTabId, pending.tileInstanceId) ||
    wentToAnotherTile(pending)
  );
}

function stopWatchingOnceIdle(): void {
  if (
    pendingReveals.size > 0 ||
    revealedThreads.size > 0 ||
    pendingLookUps.size > 0
  )
    return;
  unsubscribePending?.();
  unsubscribePending = null;
}

function retirePending(epicId: string): void {
  pendingReveals.delete(epicId);
  stopWatchingOnceIdle();
  revealsChanged();
}

function retireRevealed(epicId: string): void {
  if (!revealedThreads.delete(epicId)) return;
  stopWatchingOnceIdle();
  revealsChanged();
}

function secondTileOf(viewTabId: string): string | null {
  return tilesOf(viewTabId).second?.ref.instanceId ?? null;
}

/**
 * The tile in front, and the one the artifact would open in or over: its own,
 * or else the one shown in the side pane.
 */
function tilesOfPress(viewTabId: string, artifactId: string): string[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) return [];
  const own = Object.values(canvas.tilesByInstanceId).find(
    (tile) => tile?.id === artifactId,
  )?.instanceId;
  const front = tilesOf(viewTabId).front?.ref.instanceId;
  const beside = findPaneByRole(canvas.root, "threads")?.activeTabId;
  return [front, own ?? beside].flatMap((tile) => tile ?? []);
}

/**
 * Whether the person opened or closed a thread, went to another tile or task, or
 * closed or replaced what the press was made in or would open in. A phone's
 * second side counts as the same while the phone is turned.
 */
function isLookUpOver(lookUp: PendingLookUp): boolean {
  const { epicId, viewTabId, tiles } = lookUp;
  return (
    openThreadId(epicId) !== lookUp.threadId ||
    useEpicCanvasStore.getState().activeTabId !== lookUp.activeTabId ||
    wentToAnotherTile(lookUp) ||
    secondTileOf(viewTabId) !== lookUp.secondTile ||
    !tiles.every((tile) => isInView(viewTabId, tile))
  );
}

/** Ends a press on one of these comments, which the person takes off. */
export function endLookUpsOf(annotationIds: ReadonlySet<string>): void {
  for (const [epicId, { annotationId }] of pendingLookUps)
    if (annotationIds.has(annotationId)) endAttachedCommentLookUp(epicId);
}

/** Ends the look-up of a press, which then opens nothing. */
export function endAttachedCommentLookUp(epicId: string): void {
  const lookUp = pendingLookUps.get(epicId);
  if (lookUp === undefined) return;
  pendingLookUps.delete(epicId);
  stopWatchingOnceIdle();
  lookUp.ends.abort();
}

function retireOver(): void {
  for (const [epicId, lookUp] of pendingLookUps)
    if (isLookUpOver(lookUp)) endAttachedCommentLookUp(epicId);
  for (const [epicId, pending] of pendingReveals)
    if (isOver(pending)) retirePending(epicId);
  for (const [epicId, revealed] of revealedThreads)
    if (!isThreadUnchanged(revealed)) retireRevealed(epicId);
}

function retireAll(): void {
  for (const epicId of pendingLookUps.keys()) endAttachedCommentLookUp(epicId);
  for (const epicId of pendingReveals.keys()) retirePending(epicId);
  for (const epicId of revealedThreads.keys()) retireRevealed(epicId);
}

function retireLeftSecond(
  _state: EpicCanvasStore,
  previous: EpicCanvasStore,
): void {
  const hasLeft = ({ viewTabId, tileInstanceId }: PendingReveal): boolean =>
    hasLeftSecondSide(previous, viewTabId, tileInstanceId);
  for (const [epicId, pending] of pendingReveals)
    if (hasLeft(pending)) retirePending(epicId);
  for (const [epicId, revealed] of revealedThreads)
    if (hasLeft(revealed)) retireRevealed(epicId);
}

function watchPending(): () => void {
  const unsubscribes = [
    useCommentThreadsStore.subscribe(retireOver),
    useEpicCanvasStore.subscribe(retireOver),
    useEpicCanvasStore.subscribe(retireLeftSecond),
    subscribeExplicitNestedFocusIntents(retireOver),
    subscribeToCanvasPicks(retireAll),
  ];
  return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
}

/** What a surface of the artifact in that tile still has to show. */
function pendingIn(
  { epicId, artifactId }: Pick<CommentThreadPlace, "epicId" | "artifactId">,
  tileInstanceId: string | null,
): PendingReveal | undefined {
  const pending = pendingReveals.get(epicId);
  return pending?.artifactId === artifactId &&
    pending.tileInstanceId === tileInstanceId
    ? pending
    : undefined;
}

function tryPendingReveal(
  place: Pick<CommentThreadPlace, "epicId" | "artifactId">,
  editor: RegisteredCommentEditor,
): void {
  const pending = pendingIn(place, editor.tileInstanceId);
  if (pending === undefined || !editor.isOnScreen) return;
  if (pending.kind === "attached") {
    if (!pending.isBoardShown) tryAttachedBoard(pending, editor);
    return;
  }
  const revealed = editor.reveal(pending.threadId);
  if (revealed === false || pendingReveals.get(place.epicId) !== pending)
    return;
  if (revealed === "in-page") revealedThreads.set(place.epicId, pending);
  retirePending(place.epicId);
}

/** The wait goes on for the element, which only the board itself can find. */
function tryAttachedBoard(
  pending: PendingAttached,
  editor: RegisteredCommentEditor,
): void {
  const { epicId, place } = pending;
  const board = editor.revealAttached?.(place) ?? "waits";
  if (board === "waits" || pendingReveals.get(epicId) !== pending) return;
  if (board === "gone" || place.element === null) {
    retirePending(epicId);
    return;
  }
  pendingReveals.set(epicId, { ...pending, isBoardShown: true });
  revealsChanged();
}

/** A new one each time, also for the same comment in the same tile. */
export type AwaitedAttachedComment = PendingAttached;

/**
 * The attached comment whose element that tile still has to show, once its
 * board or page is in view there.
 */
export function awaitedAttachedComment(
  artifact: Pick<CommentThreadPlace, "epicId" | "artifactId">,
  tileInstanceId: string | null,
): AwaitedAttachedComment | null {
  const pending = pendingIn(artifact, tileInstanceId);
  return pending?.kind === "attached" && pending.isBoardShown ? pending : null;
}

/**
 * The page has brought that element into view, has no place for it or has
 * failed. `false` for one that had ended before.
 */
export function finishAttachedComment(
  awaited: AwaitedAttachedComment,
): boolean {
  if (pendingReveals.get(awaited.epicId) !== awaited) return false;
  retirePending(awaited.epicId);
  return true;
}

/**
 * Shows the place of the task's active thread in that tile, once the tile can:
 * a link can come before its threads, its pages or its frame.
 */
export function requestCommentThreadAnchorReveal(
  place: CommentThreadPlace,
  threadId: string,
): void {
  requestReveal(place, (owed) => ({ ...owed, kind: "thread", threadId }));
}

/**
 * Shows what an attached comment is on in that tile, once the tile can. Closes
 * the task's open thread, whose place would be shown over it.
 */
export function requestAttachedCommentReveal(
  tile: CommentThreadPlace,
  place: AttachedCommentPlace,
): void {
  useCommentThreadsStore.getState().setActiveThread(tile.epicId, null);
  requestReveal(tile, (owed) => ({
    ...owed,
    kind: "attached",
    place,
    isBoardShown: false,
  }));
}

/** A press ends what an earlier one in the task still waits for. */
function startPress(epicId: string): symbol {
  const press = Symbol("press");
  lastPresses.set(epicId, press);
  endAttachedCommentLookUp(epicId);
  retireRevealed(epicId);
  return press;
}

/**
 * Starts a press on an attached comment whose artifact has to be looked up
 * before it opens. The signal aborts once {@link isLookUpOver}, once the person
 * opens something else in the task or picks something on a canvas, and with each
 * of `within`, which stand for what covers the tiles where the press was made.
 * `finish` is for when the answer is in.
 */
export function startAttachedCommentLookUp(
  press: {
    readonly epicId: string;
    readonly viewTabId: string;
    readonly artifactId: string;
    readonly annotationId: string;
  },
  within: ReadonlyArray<AbortSignal>,
): { readonly signal: AbortSignal; readonly finish: () => void } {
  const { epicId, viewTabId, artifactId, annotationId } = press;
  startPress(epicId);
  retirePending(epicId);
  const ends = new AbortController();
  pendingLookUps.set(epicId, {
    epicId,
    viewTabId,
    annotationId,
    tileInstanceId: tilesOf(viewTabId).front?.ref.instanceId ?? null,
    ends,
    threadId: openThreadId(epicId),
    activeTabId: useEpicCanvasStore.getState().activeTabId,
    chosenSeq: lastExplicitNestedFocusIntentSeq(epicId, viewTabId),
    tiles: tilesOfPress(viewTabId, artifactId),
    secondTile: secondTileOf(viewTabId),
  });
  unsubscribePending ??= watchPending();
  const finish = (): void => {
    if (pendingLookUps.get(epicId)?.ends === ends)
      endAttachedCommentLookUp(epicId);
  };
  for (const cover of within)
    cover.addEventListener("abort", finish, { signal: ends.signal });
  return { signal: ends.signal, finish };
}

function requestReveal(
  place: CommentThreadPlace,
  pendingOf: (owed: OwedReveal) => PendingReveal,
): void {
  const { epicId, artifactId, viewTabId, tileInstanceId } = place;
  const press = startPress(epicId);
  if (tileInstanceId === null) {
    retirePending(epicId);
    return;
  }
  pendingReveals.set(
    epicId,
    pendingOf({
      epicId,
      artifactId,
      viewTabId,
      tileInstanceId,
      press,
      chosenSeq: lastExplicitNestedFocusIntentSeq(epicId, viewTabId),
    }),
  );
  unsubscribePending ??= watchPending();
  revealsChanged();
  for (const editor of editorsByArtifact.get(registryKey(epicId, artifactId)) ??
    [])
    tryPendingReveal(place, editor);
  // Edit on a closed card asks too, and nothing waits for a thread not open.
  retireOver();
}

function registryKey(epicId: string, artifactId: string): string {
  return `${epicId}::${artifactId}`;
}

function findThreadAnchorRange(
  editor: Editor,
  threadId: string,
): { readonly from: number; readonly to: number } | null {
  let range: { readonly from: number; readonly to: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (range !== null) return false;
    if (!node.isText) return true;
    const anchor = node.marks.find(
      (mark) =>
        mark.type.name === "threadAnchor" && mark.attrs.threadId === threadId,
    );
    if (anchor === undefined) return true;
    range = { from: pos, to: pos + node.nodeSize };
    return false;
  });
  return range;
}

/** What a person does in a text to read or write it. */
const TEXT_USES = ["pointerdown", "wheel", "keydown", "beforeinput"] as const;

/**
 * Hears a Markdown text that others' changes reach, a thread's mark among them,
 * and a person who starts to use it.
 */
function watchText(
  editor: Editor,
  heard: { readonly onArrival: () => void; readonly onUse: () => void },
): () => void {
  const onTransaction = ({
    transaction,
  }: {
    readonly transaction: Transaction;
  }): void => {
    if (
      transaction.docChanged &&
      transaction.getMeta(ySyncPluginKey) !== undefined
    )
      heard.onArrival();
  };
  const root = editor.view.dom;
  editor.on("transaction", onTransaction);
  for (const use of TEXT_USES)
    root.addEventListener(use, heard.onUse, { passive: true });
  return () => {
    editor.off("transaction", onTransaction);
    for (const use of TEXT_USES) root.removeEventListener(use, heard.onUse);
  };
}

interface CommentEditorScope {
  readonly epicId: string;
  readonly artifactId: string;
  /** The tile the surface is in, `null` outside every tile. */
  readonly tileInstanceId: string | null;
  readonly isActive: boolean;
  /** The task is shown, with the surface's tab in front in its pane. */
  readonly isOnScreen: boolean;
  /** Whose anchored drafts this surface shows, when it can show any. */
  readonly draftOwner?: AnchoredDraftOwner;
}

export type RegisterCommentEditorArgs = CommentEditorScope &
  (
    | {
        readonly editor: Editor;
        readonly reveal?: never;
        readonly revealAttached?: never;
      }
    | {
        readonly reveal: (threadId: string) => ThreadReveal;
        /** Left out by a surface that no attached comment is on. */
        readonly revealAttached?: (
          place: AttachedCommentPlace,
        ) => AttachedBoardReveal;
        readonly editor?: never;
      }
  );

export function registerCommentEditor(
  args: RegisterCommentEditorArgs,
): () => void {
  const { epicId, artifactId, tileInstanceId, isActive, isOnScreen } = args;
  const reveal =
    args.reveal ??
    ((threadId: string): boolean => {
      const editor = args.editor;
      if (editor.isDestroyed) return false;
      const range = findThreadAnchorRange(editor, threadId);
      if (range === null) return false;
      scrollRangeIntoView(editor, range);
      return true;
    });
  const key = registryKey(epicId, artifactId);
  const editors =
    editorsByArtifact.get(key) ?? new Set<RegisteredCommentEditor>();
  const registered: RegisteredCommentEditor = {
    reveal,
    revealAttached: args.revealAttached,
    tileInstanceId,
    isActive,
    isOnScreen,
    draftOwner: args.draftOwner,
  };
  editors.add(registered);
  editorsByArtifact.set(key, editors);
  surfacesChanged();
  tryPendingReveal(args, registered);
  const stopWatching =
    args.editor === undefined
      ? undefined
      : watchText(args.editor, {
          onArrival: () => tryPendingReveal(args, registered),
          // A mark that comes later must not move what they are reading.
          onUse: () => {
            if (pendingIn(args, tileInstanceId) !== undefined)
              retirePending(epicId);
          },
        });

  return () => {
    stopWatching?.();
    editors.delete(registered);
    if (editors.size === 0) editorsByArtifact.delete(key);
    surfacesChanged();
  };
}

function elementForDomNode(node: Node): HTMLElement | null {
  if (node.nodeType === 3) return node.parentElement;
  if (node instanceof HTMLElement) return node;
  return null;
}

function scrollRangeIntoView(
  editor: Editor,
  range: { readonly from: number; readonly to: number },
): void {
  const element = elementForDomNode(editor.view.domAtPos(range.from).node);
  element?.scrollIntoView({
    block: "center",
    inline: "nearest",
    behavior: "smooth",
  });
}

function activeFirstEditors(
  epicId: string,
  artifactId: string,
): readonly RegisteredCommentEditor[] {
  const editors = [
    ...(editorsByArtifact.get(registryKey(epicId, artifactId)) ?? []),
  ];
  return [
    ...editors.filter((entry) => entry.isActive),
    ...editors.filter((entry) => !entry.isActive),
  ];
}

/**
 * The mounted surface that can show a draft of the artifact: the one it was
 * written in while that is still open, or else the active one.
 */
export function commentDraftOwner(
  epicId: string,
  artifactId: string,
  draft: AnchoredCommentDraft,
  scope: "origin" | "any",
): AnchoredDraftOwner | null {
  const owners = activeFirstEditors(epicId, artifactId).flatMap(
    ({ draftOwner }) => (draftOwner === undefined ? [] : [draftOwner]),
  );
  if (scope === "origin" && draft.commentCardId !== undefined) {
    return (
      owners.find((owner) => owner.commentCardId === draft.commentCardId) ??
      null
    );
  }
  return (
    owners.find((owner) => ownsAnchoredDraft(draft, owner)) ??
    (scope === "any" ? owners.at(0) : undefined) ??
    null
  );
}

export function clearCommentEditorRegistryForTests(): void {
  editorsByArtifact.clear();
  pendingReveals.clear();
  pendingLookUps.clear();
  revealedThreads.clear();
  beingSelected.clear();
  lastPresses.clear();
  unsubscribePending?.();
  unsubscribePending = null;
}
