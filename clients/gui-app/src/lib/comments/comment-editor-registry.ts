import type { Editor } from "@tiptap/core";
import {
  ownsAnchoredDraft,
  type AnchoredCommentDraft,
  type AnchoredDraftOwner,
} from "@/stores/comments/anchored-draft-store";
import {
  lastExplicitNestedFocusIntentSeq,
  subscribeExplicitNestedFocusIntents,
} from "@/lib/nested-focus-navigation-intent";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { makeSelectActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

interface RegisteredCommentEditor {
  readonly reveal: (threadId: string) => boolean;
  readonly tileInstanceId: string | null;
  readonly isActive: boolean;
  readonly isOnScreen: boolean;
  readonly draftOwner: AnchoredDraftOwner | undefined;
}

const editorsByArtifact = new Map<string, Set<RegisteredCommentEditor>>();

/** An artifact in one view of its task. */
export interface CommentThreadPlace {
  readonly epicId: string;
  readonly artifactId: string;
  readonly viewTabId: string;
}

/**
 * An opened thread whose place in the artifact is still to be shown. One tile
 * owes it: the one that was in front as the thread was opened. It waits for
 * that tile to be on screen and ready, and ends once shown or {@link isOver}.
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

/** Hears each surface that starts or stops showing an artifact. */
export function subscribeToCommentEditors(listener: () => void): () => void {
  surfaceListeners.add(listener);
  return () => surfaceListeners.delete(listener);
}
function surfacesChanged(): void {
  for (const listener of surfaceListeners) listener();
}

function tileInFront(viewTabId: string): string | null {
  const select = makeSelectActiveTileRef(viewTabId);
  return select(useEpicCanvasStore.getState())?.instanceId ?? null;
}

/**
 * Whether the person opened another thread or closed this one, went to another
 * tile of the view, or closed it. A tile that comes to the front by itself, as
 * one can while a task loads, ends nothing.
 */
function isOver(pending: PendingReveal): boolean {
  const { epicId, viewTabId } = pending;
  const { activeByEpicId } = useCommentThreadsStore.getState();
  if (activeByEpicId[epicId] !== pending.threadId) return true;
  const inFront = tileInFront(viewTabId);
  if (inFront === pending.tileInstanceId) return false;
  return (
    inFront === null ||
    lastExplicitNestedFocusIntentSeq(epicId, viewTabId) > pending.chosenSeq
  );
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

function watchPending(): () => void {
  const unsubscribes = [
    useCommentThreadsStore.subscribe(retireOver),
    // A choice of a tile is stamped before the tile changes, or after.
    useEpicCanvasStore.subscribe(retireOver),
    subscribeExplicitNestedFocusIntents(retireOver),
  ];
  return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
}

function tryPendingReveal(epicId: string): void {
  const pending = pendingReveals.get(epicId);
  if (pending === undefined) return;
  const editors = editorsByArtifact.get(
    registryKey(epicId, pending.artifactId),
  );
  const shown = [...(editors ?? [])].some(
    (editor) =>
      editor.tileInstanceId === pending.tileInstanceId &&
      editor.isOnScreen &&
      editor.reveal(pending.threadId),
  );
  if (shown && pendingReveals.get(epicId) === pending) retirePending(epicId);
}

/**
 * Shows the place of the task's active thread in the tile in front, once that
 * tile can: a link can come before its threads, its pages or its frame.
 */
export function requestCommentThreadAnchorReveal(
  place: CommentThreadPlace,
  threadId: string,
): void {
  const { epicId, artifactId, viewTabId } = place;
  const tileInstanceId = tileInFront(viewTabId);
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
  tryPendingReveal(epicId);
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
  tryPendingReveal(epicId);

  return () => {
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
  unsubscribePending?.();
  unsubscribePending = null;
}
