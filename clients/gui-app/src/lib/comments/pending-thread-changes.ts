import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { toast } from "sonner";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { commentThreadReadPreflight } from "@/hooks/comments/use-epic-comment-threads";
import {
  COMMENT_EDIT_FAILED,
  invalidateCommentThreads,
  type EditCommentVariables,
  type ReplyCommentVariables,
  type ResolveCommentThreadVariables,
} from "@/hooks/comments/use-comment-thread-mutations";
import type { HostRpcRegistry } from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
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
import { newerCommentText } from "./newer-comment-text";
import {
  LAST_LIST_REFRESH_AT_MS,
  livePushedThreads,
} from "./pending-comment-sender";

type ThreadComment = CommentThreadWire["comments"][number];
type PendingReply = Extract<PendingThreadChange, { kind: "reply" }>;
type PendingEdit = Extract<PendingThreadChange, { kind: "edit" }>;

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
  const edits = new Map<string, PendingEdit>();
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
    // later one. A failed edit is nowhere else, so it stays, unless it is back
    // in its edit box.
    return edit === undefined ||
      edit.returned ||
      (edit.status !== "failed" && comment.updatedAt !== edit.listed.updatedAt)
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
  return comment?.updatedAt !== change.listed.updatedAt;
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
        return change.kind === "resolve"
          ? { ...change, status }
          : { ...change, status, returned };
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
  const { epicId } = variables;
  return new Promise((resolve) => {
    const ready = (): void => {
      if (isPending(change) && threadWriteHeld(variables)) return;
      for (const stop of stops) stop();
      resolve();
    };
    const stops = [
      subscribeToRegisteredEpics(getOpenEpicRegistry(), [epicId], ready),
      getEpicSessionController().subscribe(ready),
      usePendingThreadChangeStore.subscribe(ready),
    ];
    ready();
  });
}

/** Returns true when the queue should try this same request after a hold. */
function handleThreadWriteFailure(
  change: PendingThreadChange,
  origin: CommentWriteOrigin,
  error: unknown,
): boolean {
  const { kind, variables } = change;
  const outcome =
    error instanceof HostRpcError
      ? hostWriteFailureOutcome(error, origin.handle?.hostId ?? null)
      : "unknown";
  const interruptedByHold = consumeThreadWriteHold(variables);
  const ended = !commentOriginStands(origin);
  if (outcome === "not-sent" && interruptedByHold && !ended) return true;
  if (kind === "reply" && outcome === "unknown")
    repliesWithUnknownOutcome.add(variables);
  if (kind === "resolve") discardPendingThreadChange(change);
  else if (kind === "edit")
    setStatus(change, "failed", ended || outcome === "unknown");
  else
    // Only an unsent reply can be composed again under a new key.
    setStatus(
      change,
      "failed",
      ended &&
        outcome === "not-sent" &&
        !repliesWithUnknownOutcome.has(variables),
    );
  return false;
}

function failEdit(change: PendingEdit, returned: boolean): void {
  if (!isPending(change)) return;
  setStatus(change, "failed", returned);
  toast.error(COMMENT_EDIT_FAILED);
}

/** Whether the edit would replace anything but the text the person saw. */
function isOvertaken(
  { variables, listed }: PendingEdit,
  comment: ThreadComment | undefined,
): boolean {
  const edit = { content: variables.content, over: listed.content };
  return (
    comment === undefined || newerCommentText(edit, comment.content) !== null
  );
}

function commentIn(
  threads: readonly CommentThreadWire[],
  { threadId, commentId }: EditCommentVariables,
): ThreadComment | undefined {
  return threads
    .find((thread) => thread.threadId === threadId)
    ?.comments.find((comment) => comment.commentId === commentId);
}

/**
 * Keeps back an edit whose comment was changed or deleted since the person saw
 * it, as the server takes any. A changed one puts the edit back in its box,
 * which shows the newer text. Of a deleted one, the comments panel has the text.
 */
function keepBackOvertakenEdit(change: PendingEdit): boolean {
  const { epicId, artifactId } = change.variables;
  const pushed = livePushedThreads(epicId, artifactId);
  if (pushed === null) return false;
  const comment = commentIn(pushed, change.variables);
  if (!isOvertaken(change, comment)) return false;
  failEdit(change, comment !== undefined);
  return true;
}

interface AskedEdit {
  readonly change: PendingEdit;
  readonly client: HostClient<HostRpcRegistry>;
}

/** The edit with the computer to ask for the list, where none is pushed. */
function clientToAsk(change: PendingEdit): AskedEdit | null {
  const { epicId, artifactId } = change.variables;
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null || livePushedThreads(epicId, artifactId) !== null)
    return null;
  const client = getEpicSessionHandleHostClient(handle);
  return client === null ? null : { change, client };
}

/**
 * {@link keepBackOvertakenEdit} by the list as that computer has it now. Also
 * `true` for an edit that was dropped while it answered.
 */
async function keepBackAfterAsking(
  { change, client }: AskedEdit,
  origin: CommentWriteOrigin,
): Promise<boolean> {
  const { variables } = change;
  const { epicId, artifactType, artifactId } = variables;
  const request = () => {
    commentThreadReadPreflight(epicId, null)();
    return client.request("epic.listCommentThreads", {
      epicId,
      artifactType,
      artifactId,
    });
  };
  let comment: ThreadComment | undefined;
  try {
    const { threads } = await queryClient.fetchQuery({
      // A key of its own: the read of the list on screen can have begun before
      // the press, and other writes cancel it.
      queryKey: [
        ...hostQueryKeys.methodScope(
          client.getActiveHostId(),
          "epic.listCommentThreads",
        ),
        "before-edit",
        change.id,
      ],
      queryFn: request,
      staleTime: 0,
      gcTime: 0,
      retry: false,
    });
    comment = commentIn(threads, variables);
  } catch {
    failEdit(change, !commentOriginStands(origin));
    return true;
  }
  if (!isOvertaken(change, comment)) return !isPending(change);
  // The list on screen is older than this one.
  await invalidateCommentThreads(
    queryClient,
    {
      hostId: client.getActiveHostId(),
      viewerUserId: useAuthStore.getState().contextMetadata?.userId ?? "",
    },
    variables,
    false,
  );
  failEdit(change, comment !== undefined);
  return true;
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
        if (change.kind === "edit" && keepBackOvertakenEdit(change)) return;
        const asked = change.kind === "edit" ? clientToAsk(change) : null;
        if (asked !== null && (await keepBackAfterAsking(asked, origin)))
          return;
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

/** `listed` is the comment as its list has it now, and as the person saw it. */
export function sendPendingEdit(
  variables: EditCommentVariables,
  listed: Pick<ThreadComment, "content" | "updatedAt">,
  save: SaveThreadChange,
): void {
  savePendingThreadChange(
    {
      ...saving(),
      kind: "edit",
      variables,
      editedAt: Date.now(),
      listed,
      returned: false,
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
