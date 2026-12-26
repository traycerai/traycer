import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { holdRegisteredArtifactPin } from "@/lib/registries/registered-artifact-pin";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EditCommentVariables,
  ReplyCommentVariables,
  ResolveCommentThreadVariables,
} from "@/hooks/comments/use-comment-thread-mutations";
import { useAuthStore } from "@/stores/auth/auth-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  bindCommentOrigin,
  captureCommentOrigin,
  commentOriginOf,
  commentOriginStands,
  type CommentWriteOrigin,
} from "./comment-write-origin";
import {
  consumeThreadWriteHold,
  rememberThreadWriteStanding,
  threadWriteHeld,
} from "./thread-comment-standing";
import {
  readPendingThreadChanges,
  usePendingThreadChangeStore,
  type PendingThreadChange,
  type PendingThreadChangeStatus,
} from "@/stores/comments/pending-thread-change-store";
import { LAST_LIST_REFRESH_AT_MS } from "./pending-comment-sender";

type ThreadComment = CommentThreadWire["comments"][number];
type PendingReply = Extract<PendingThreadChange, { kind: "reply" }>;

/** The session `variables` was pressed in; bound at the first call. */
const pressedIn = (variables: PendingThreadChange["variables"]) =>
  commentOriginOf(variables, getOpenEpicRegistry().peek(variables.epicId));

/** Sends a change's request. Rejects when it is refused or its answer is lost. */
export type SaveThreadChange = (
  change: PendingThreadChange,
) => Promise<unknown>;

/** The listed comments by the reply's author that it was sent without. */
function newComments(
  comments: readonly ThreadComment[],
  reply: PendingReply,
): readonly ThreadComment[] {
  const before = new Set(reply.listedIds);
  return comments.filter(
    ({ commentId, author }) =>
      author.userId === reply.comment.author.userId && !before.has(commentId),
  );
}

/**
 * The listed comment that took a sent reply's place, if the list has it. A
 * thread's replies are sent one after another, so the comments by their author
 * that are new to a reply are those of the replies ahead of it, then its own.
 */
function listedReply(
  comments: readonly ThreadComment[],
  reply: PendingReply,
): string | undefined {
  return reply.status === "failed"
    ? undefined
    : newComments(comments, reply).at(reply.ahead.length)?.commentId;
}

function withChanges(
  thread: CommentThreadWire,
  changes: readonly PendingThreadChange[],
): CommentThreadWire {
  let { resolved } = thread;
  const edits = new Map<
    string,
    Extract<PendingThreadChange, { kind: "edit" }>
  >();
  const replies: ThreadComment[] = [];
  for (const change of changes) {
    if (change.kind === "resolve") resolved = change.variables.resolved;
    else if (change.kind === "edit")
      edits.set(change.variables.commentId, change);
    else if (listedReply(thread.comments, change) === undefined)
      replies.push(change.comment);
  }
  const comments = thread.comments.map((comment) => {
    const edit = edits.get(comment.commentId);
    // A comment the list changed since is the list's: it has the edit, or a
    // later one. A failed edit is nowhere else, so it stays.
    return edit === undefined ||
      (edit.status !== "failed" && comment.updatedAt !== edit.listedUpdatedAt)
      ? comment
      : {
          ...comment,
          content: edit.variables.content,
          updatedAt: edit.editedAt,
        };
  });
  return { ...thread, resolved, comments: [...comments, ...replies] };
}

function byThreadId(
  changes: readonly PendingThreadChange[],
): ReadonlyMap<string, readonly PendingThreadChange[]> {
  const grouped = new Map<string, PendingThreadChange[]>();
  for (const change of changes) {
    const { threadId } = change.variables;
    grouped.set(threadId, [...(grouped.get(threadId) ?? []), change]);
  }
  return grouped;
}

/**
 * An artifact's listed threads with its pending replies, edits and resolves
 * applied. A thread with none is the list's own object.
 */
export function withPendingThreadChanges(
  threads: readonly CommentThreadWire[] | null,
  changes: readonly PendingThreadChange[],
): readonly CommentThreadWire[] | null {
  if (threads === null || changes.length === 0) return threads;
  const grouped = byThreadId(changes);
  return threads.map((thread) => {
    const own = grouped.get(thread.threadId);
    return own === undefined ? thread : withChanges(thread, own);
  });
}

/** Whether the list's own thread shows the change, or has lost its comment. */
function isListed(
  thread: CommentThreadWire,
  change: Exclude<PendingThreadChange, PendingReply>,
): boolean {
  if (change.kind === "resolve")
    return thread.resolved === change.variables.resolved;
  const comment = thread.comments.find(
    ({ commentId }) => commentId === change.variables.commentId,
  );
  return comment?.updatedAt !== change.listedUpdatedAt;
}

/**
 * Takes the thread list a surface shows, and removes the saved changes that
 * are in it: the list's own thread is on screen from then on. One that is not
 * saved yet stays while it is listed, as a server also lists what it has only
 * queued and can still turn down.
 *
 * A reply whose comment is listed is no longer waited for by the replies
 * behind it: they count that comment as listed instead, so deleting it later
 * does not move them.
 */
export function settleListedThreadChanges(
  epicId: string,
  artifactId: string,
  threads: readonly CommentThreadWire[] | null,
): void {
  if (threads === null) return;
  const all = readPendingThreadChanges(epicId);
  const grouped = byThreadId(
    all.filter(({ variables }) => variables.artifactId === artifactId),
  );
  const settled = new Set<string>();
  /** The listed comment that took each reply's place, by the reply's id. */
  const arrived = new Map<string, string>();
  // A surface can show a part of the list, so a thread it lacks says nothing.
  for (const thread of threads)
    for (const change of grouped.get(thread.threadId) ?? []) {
      const comment =
        change.kind === "reply"
          ? listedReply(thread.comments, change)
          : undefined;
      if (comment !== undefined) arrived.set(change.id, comment);
      const listed =
        change.kind === "reply"
          ? comment !== undefined
          : isListed(thread, change);
      if (listed && change.status === "saved") settled.add(change.id);
    }
  let changed = settled.size > 0;
  const next = all.flatMap((change) => {
    if (settled.has(change.id)) return [];
    if (change.kind !== "reply" || !change.ahead.some((id) => arrived.has(id)))
      return [change];
    changed = true;
    return [
      {
        ...change,
        ahead: change.ahead.filter((id) => !arrived.has(id)),
        listedIds: [
          ...change.listedIds,
          ...change.ahead.flatMap((id) => arrived.get(id) ?? []),
        ],
      },
    ];
  });
  if (changed) usePendingThreadChangeStore.getState().replace(epicId, next);
}

/** The reply or edit behind a comment the thread shows, if it is pending. */
export function pendingChangeOfComment(
  changes: readonly PendingThreadChange[],
  commentId: string,
): PendingThreadChange | null {
  return (
    changes.find((change) =>
      change.kind === "reply"
        ? change.id === commentId
        : change.kind === "edit" && change.variables.commentId === commentId,
    ) ?? null
  );
}

function isPending({ id, variables }: PendingThreadChange): boolean {
  return readPendingThreadChanges(variables.epicId).some(
    (change) => change.id === id,
  );
}

function setStatus(
  { id, variables }: PendingThreadChange,
  status: PendingThreadChangeStatus,
  returned: boolean,
): void {
  const { epicId } = variables;
  usePendingThreadChangeStore.getState().replace(
    epicId,
    readPendingThreadChanges(epicId).map((change) => {
      if (change.id === id)
        return change.kind === "reply"
          ? { ...change, status, returned }
          : { ...change, status };
      // A failed reply has no comment for the replies behind it to wait for.
      return status === "failed" && change.kind === "reply"
        ? { ...change, ahead: change.ahead.filter((ahead) => ahead !== id) }
        : change;
    }),
  );
}

/** Takes the change off the screen: the thread list is shown as it is. */
export function discardPendingThreadChange(change: PendingThreadChange): void {
  if (!isPending(change)) return;
  const { epicId } = change.variables;
  usePendingThreadChangeStore.getState().replace(
    epicId,
    readPendingThreadChanges(epicId).filter(({ id }) => id !== change.id),
  );
}

/** The last send of each thread's replies, which the next one waits for. */
const replyTurns = new Map<string, Promise<void>>();
const repliesWithUnknownOutcome = new WeakSet<object>();

function waitForThreadStanding(change: PendingThreadChange): Promise<void> {
  const { variables } = change;
  const { epicId, artifactId } = variables;
  return new Promise((resolve) => {
    const ready = (): void => {
      if (isPending(change) && threadWriteHeld(variables)) return;
      for (const stop of stops) stop();
      resolve();
    };
    const stops = [
      holdRegisteredArtifactPin(epicId, artifactId, ready),
      subscribeToRegisteredEpics(getOpenEpicRegistry(), [epicId], ready),
      getEpicSessionController().subscribe(ready),
      usePendingThreadChangeStore.subscribe(ready),
    ];
    ready();
  });
}

const rpcMethods = {
  reply: "epic.replyToCommentThread",
  edit: "epic.editComment",
  resolve: "epic.setCommentThreadResolved",
} as const;

/** Returns true when the queue should try this same request after a hold. */
function handleThreadWriteFailure(
  change: PendingThreadChange,
  origin: CommentWriteOrigin,
  error: unknown,
): boolean {
  const { kind, variables } = change;
  const outcome = hostWriteFailureOutcome(
    toHostRpcError(error, rpcMethods[kind]),
    origin.handle?.hostId ?? null,
  );
  const interruptedByHold = consumeThreadWriteHold(variables);
  const ended = !commentOriginStands(origin);
  if (outcome === "not-sent" && interruptedByHold && !ended) return true;
  if (kind === "reply" && outcome === "unknown")
    repliesWithUnknownOutcome.add(variables);
  // A reply's text is returned only when no attempt can have saved it.
  if (kind === "resolve" || (ended && kind === "edit"))
    discardPendingThreadChange(change);
  else
    setStatus(
      change,
      "failed",
      ended &&
        outcome === "not-sent" &&
        !repliesWithUnknownOutcome.has(variables),
    );
  return false;
}

function send(change: PendingThreadChange, save: SaveThreadChange): void {
  const { variables } = change;
  const origin = pressedIn(variables);
  const controller = getEpicSessionController();
  const stopWatchingOrigin = controller.subscribe(() => {
    commentOriginStands(origin);
  });
  const stopOnRemoval = usePendingThreadChangeStore.subscribe(() => {
    if (!isPending(change)) stopWatching();
  });
  function stopWatching(): void {
    stopWatchingOrigin();
    stopOnRemoval();
  }
  const attempt = async (): Promise<void> => {
    try {
      while (isPending(change)) {
        if (threadWriteHeld(variables)) {
          await waitForThreadStanding(change);
          if (!isPending(change)) return;
        }
        try {
          await save(change);
        } catch (error) {
          if (!isPending(change)) return;
          if (handleThreadWriteFailure(change, origin, error)) continue;
          return;
        }
        if (!isPending(change)) return;
        setStatus(change, "saved", false);
        // A later write can replace the change before the list shows it.
        window.setTimeout(
          () => discardPendingThreadChange(change),
          LAST_LIST_REFRESH_AT_MS,
        );
        return;
      }
    } finally {
      stopWatching();
    }
  };
  if (change.kind !== "reply") {
    void attempt();
    return;
  }
  const { threadId } = variables;
  const turn = (replyTurns.get(threadId) ?? Promise.resolve()).then(attempt);
  replyTurns.set(threadId, turn);
  void turn.then(() => {
    if (replyTurns.get(threadId) === turn) replyTurns.delete(threadId);
  });
}

/**
 * Shows a reply, an edit or a resolve in its thread at once and saves it from
 * here on, whatever becomes of the card that sent it.
 */
function savePendingThreadChange(
  change: PendingThreadChange,
  save: SaveThreadChange,
): void {
  // Bound here, at the press, and not when a queued send takes its turn.
  pressedIn(change.variables);
  rememberThreadWriteStanding(change.variables);
  usePendingThreadChangeStore.getState().add(change);
  send(change, save);
}

const saving = (): { readonly id: string; readonly status: "saving" } => ({
  id: crypto.randomUUID(),
  status: "saving",
});

/**
 * A reply's place among the thread's comments, as `listed` has them now. The
 * replies it waits behind are the unlisted ones before it and those they wait
 * behind in turn, which covers one that has left the screen unlisted.
 */
function replyPlace(
  { epicId, threadId }: ReplyCommentVariables,
  listed: readonly ThreadComment[],
): Pick<PendingReply, "listedIds" | "ahead"> {
  const ahead = new Set<string>();
  for (const change of readPendingThreadChanges(epicId)) {
    if (
      change.kind !== "reply" ||
      change.variables.threadId !== threadId ||
      change.status === "failed"
    )
      continue;
    const arrived = newComments(listed, change).length;
    if (arrived > change.ahead.length) continue;
    for (const id of change.ahead.slice(arrived)) ahead.add(id);
    ahead.add(change.id);
  }
  return {
    listedIds: listed.map(({ commentId }) => commentId),
    ahead: [...ahead],
  };
}

/** `listed` are the thread's comments as its list has them now. */
export function sendPendingReply(
  variables: ReplyCommentVariables,
  listed: readonly ThreadComment[],
  save: SaveThreadChange,
): void {
  const viewer = useAuthStore.getState().contextMetadata;
  const change = saving();
  savePendingThreadChange(
    {
      ...change,
      kind: "reply",
      variables,
      comment: {
        commentId: change.id,
        content: variables.content,
        createdAt: Date.now(),
        updatedAt: null,
        author: {
          userId: viewer?.userId ?? "",
          fallbackHandle: viewer?.username ?? null,
        },
      },
      ...replyPlace(variables, listed),
      returned: false,
    },
    save,
  );
}

/** `listedUpdatedAt` is the comment's `updatedAt` as its list has it now. */
export function sendPendingEdit(
  variables: EditCommentVariables,
  listedUpdatedAt: number | null,
  save: SaveThreadChange,
): void {
  savePendingThreadChange(
    {
      ...saving(),
      kind: "edit",
      variables,
      editedAt: Date.now(),
      listedUpdatedAt,
    },
    save,
  );
}

export function sendPendingResolve(
  variables: ResolveCommentThreadVariables,
  save: SaveThreadChange,
): void {
  savePendingThreadChange({ ...saving(), kind: "resolve", variables }, save);
}

/**
 * Sends a failed reply or edit again, with the request it had. A reply goes
 * behind the thread's other replies, and `listed` are the thread's comments
 * now.
 */
export function retryPendingThreadChange(
  change: PendingThreadChange,
  listed: readonly ThreadComment[],
  save: SaveThreadChange,
): void {
  if (!isPending(change)) return;
  discardPendingThreadChange(change);
  if (
    change.kind === "reply" &&
    repliesWithUnknownOutcome.has(change.variables) &&
    !commentOriginStands(pressedIn(change.variables))
  ) {
    const { epicId } = change.variables;
    const handle = getOpenEpicRegistry().peek(epicId);
    bindCommentOrigin(change.variables, captureCommentOrigin(handle, epicId));
  }
  savePendingThreadChange(
    change.kind === "reply"
      ? {
          ...change,
          status: "saving",
          ...replyPlace(change.variables, listed),
        }
      : { ...change, status: "saving" },
    save,
  );
}
