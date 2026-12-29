import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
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
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

interface RegisteredCommentEditor {
  readonly reveal: (threadId: string) => boolean;
  readonly tileInstanceId: string | null;
  readonly isActive: boolean;
  readonly isOnScreen: boolean;
  readonly draftOwner: AnchoredDraftOwner | undefined;
}

const editorsByArtifact = new Map<string, Set<RegisteredCommentEditor>>();

/** Where an opened thread's place in the artifact is to be shown. */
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
 * An opened thread whose place in the artifact is still to be shown. One tile
 * owes it, named as the thread was opened. It waits for that tile to be on
 * screen and ready, and ends once shown or {@link isOver}.
 */
interface PendingReveal extends CommentThreadPlace {
  readonly threadId: string;
  readonly tileInstanceId: string;
  /** The person's last choice of a tile in that view before this. */
  readonly chosenSeq: number;
}

/** By task: a thread opened later replaces the one before. */
const pendingReveals = new Map<string, PendingReveal>();
let unsubscribePending: (() => void) | null = null;
const surfaceListeners = new Set<() => void>();

/** By task, the opened thread a tile was last told to show. */
const revealedThreads = new Map<string, RevealedThread>();
const revealListeners = new Set<() => void>();

/** A new one each time, also for the same thread in the same tile. */
export interface RevealedThread {
  readonly threadId: string;
  readonly tileInstanceId: string;
}

export function revealedThread(epicId: string): RevealedThread | null {
  return revealedThreads.get(epicId) ?? null;
}

export function subscribeToRevealedThreads(listener: () => void): () => void {
  revealListeners.add(listener);
  return () => revealListeners.delete(listener);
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

/**
 * Whether the person opened another thread or closed this one, went to another
 * tile of the view, or the tile is gone. A tile that comes to the front by
 * itself, as one can while a task loads, ends nothing, and neither does
 * choosing this tile again.
 */
function isOver(pending: PendingReveal): boolean {
  const { epicId, viewTabId, tileInstanceId } = pending;
  const { activeByEpicId } = useCommentThreadsStore.getState();
  if (activeByEpicId[epicId] !== pending.threadId) return true;
  if (!isInView(viewTabId, tileInstanceId)) return true;
  if (lastExplicitNestedFocusIntentSeq(epicId, viewTabId) <= pending.chosenSeq)
    return false;
  const chosen = lastExplicitlyChosenTile(epicId, viewTabId);
  return chosen !== null && chosen.tileInstanceId !== tileInstanceId;
}

function retirePending(epicId: string): void {
  pendingReveals.delete(epicId);
  if (pendingReveals.size === 0) {
    unsubscribePending?.();
    unsubscribePending = null;
  }
}

function retireOver(): void {
  for (const [epicId, pending] of pendingReveals)
    if (isOver(pending)) retirePending(epicId);
}

function retireLeftSecond(
  _state: EpicCanvasStore,
  previous: EpicCanvasStore,
): void {
  for (const [epicId, { viewTabId, tileInstanceId }] of pendingReveals)
    if (hasLeftSecondSide(previous, viewTabId, tileInstanceId))
      retirePending(epicId);
}

function watchPending(): () => void {
  const unsubscribes = [
    useCommentThreadsStore.subscribe(retireOver),
    useEpicCanvasStore.subscribe(retireOver),
    useEpicCanvasStore.subscribe(retireLeftSecond),
    subscribeExplicitNestedFocusIntents(retireOver),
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
  const { threadId, tileInstanceId } = pending;
  if (!editor.reveal(threadId) || pendingReveals.get(place.epicId) !== pending)
    return;
  retirePending(place.epicId);
  revealedThreads.set(place.epicId, { threadId, tileInstanceId });
  for (const listener of revealListeners) listener();
}

/**
 * Shows the place of the task's active thread in that tile, once the tile can:
 * a link can come before its threads, its pages or its frame.
 */
export function requestCommentThreadAnchorReveal(
  place: CommentThreadPlace,
  threadId: string,
): void {
  const { epicId, artifactId, viewTabId, tileInstanceId } = place;
  if (tileInstanceId === null) {
    retirePending(epicId);
    return;
  }
  pendingReveals.set(epicId, {
    epicId,
    artifactId,
    viewTabId,
    threadId,
    tileInstanceId,
    chosenSeq: lastExplicitNestedFocusIntentSeq(epicId, viewTabId),
  });
  unsubscribePending ??= watchPending();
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
    | { readonly editor: Editor; readonly reveal?: never }
    | {
        readonly reveal: (threadId: string) => boolean;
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
  revealedThreads.clear();
  unsubscribePending?.();
  unsubscribePending = null;
}
