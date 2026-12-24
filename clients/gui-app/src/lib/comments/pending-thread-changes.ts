import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EditCommentVariables,
  ReplyCommentVariables,
  ResolveCommentThreadVariables,
} from "@/hooks/comments/use-comment-thread-mutations";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readPendingThreadChanges,
  usePendingThreadChangeStore,
  type PendingThreadChange,
  type PendingThreadChangeStatus,
} from "@/stores/comments/pending-thread-change-store";
import { LAST_LIST_REFRESH_AT_MS } from "./pending-comment-sender";

type ThreadComment = CommentThreadWire["comments"][number];
type PendingReply = Extract<PendingThreadChange, { kind: "reply" }>;

/** Sends a change's request. Rejects when it is refused or its answer is lost. */
export type SaveThreadChange = (
  change: PendingThreadChange,
) => Promise<unknown>;

/**
 * The listed comment that took each sent reply's place, by the reply's id.
 * A thread's replies are sent one after another, so its new comments by their
 * author are those replies, in the order they were sent.
 */
function listedReplies(
  thread: CommentThreadWire,
  changes: readonly PendingThreadChange[],
): ReadonlyMap<string, string> {
  const sent = changes.filter(
    (change): change is PendingReply =>
      change.kind === "reply" && change.status !== "failed",
  );
  const first = sent.at(0);
  if (first === undefined) return new Map();
  const before = new Set(first.listedIds);
  const listed = thread.comments.filter(
    ({ commentId, author }) =>
      author.userId === first.comment.author.userId && !before.has(commentId),
  );
  return new Map(
    listed
      .slice(0, sent.length)
      .map(({ commentId }, index): [string, string] => [
        sent[index].id,
        commentId,
      ]),
  );
}

function withChanges(
  thread: CommentThreadWire,
  changes: readonly PendingThreadChange[],
): CommentThreadWire {
  const listed = listedReplies(thread, changes);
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
    else if (!listed.has(change.id)) replies.push(change.comment);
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
  change: PendingThreadChange,
  listed: ReadonlyMap<string, string>,
): boolean {
  switch (change.kind) {
    case "reply":
      return listed.has(change.id);
    case "edit": {
      const comment = thread.comments.find(
        ({ commentId }) => commentId === change.variables.commentId,
      );
      return comment?.updatedAt !== change.listedUpdatedAt;
    }
    case "resolve":
      return thread.resolved === change.variables.resolved;
  }
}

/**
 * Takes the thread list a surface shows, and removes the saved changes that
 * are in it: the list's own thread is on screen from then on. One that is not
 * saved yet stays while it is listed, as a server also lists what it has only
 * queued and can still turn down.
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
  /** The listed comments that took a settled reply's place, by thread. */
  const taken = new Map<string, readonly string[]>();
  for (const [threadId, changes] of grouped) {
    // A surface can show a part of the list, so a thread it lacks says nothing.
    const thread = threads.find((listed) => listed.threadId === threadId);
    if (thread === undefined) continue;
    const listed = listedReplies(thread, changes);
    for (const change of changes)
      if (change.status === "saved" && isListed(thread, change, listed))
        settled.add(change.id);
    taken.set(
      threadId,
      [...listed].flatMap(([id, commentId]) =>
        settled.has(id) ? [commentId] : [],
      ),
    );
  }
  if (settled.size === 0) return;
  usePendingThreadChangeStore.getState().replace(
    epicId,
    all.flatMap((change) => {
      if (settled.has(change.id)) return [];
      const listed = taken.get(change.variables.threadId) ?? [];
      // The replies still waiting must not count those comments as theirs.
      return change.kind === "reply" && listed.length > 0
        ? [{ ...change, listedIds: [...change.listedIds, ...listed] }]
        : [change];
    }),
  );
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
): void {
  const { epicId } = variables;
  usePendingThreadChangeStore.getState().replace(
    epicId,
    readPendingThreadChanges(epicId).map((change) =>
      change.id === id ? { ...change, status } : change,
    ),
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

function send(change: PendingThreadChange, save: SaveThreadChange): void {
  const attempt = async (): Promise<void> => {
    // Discarded while it waited for the reply before it.
    if (!isPending(change)) return;
    try {
      await save(change);
    } catch {
      // The mutation hook has told the person why. A resolve has no text to
      // keep, so the thread just shows what the list says again.
      if (change.kind === "resolve") discardPendingThreadChange(change);
      else setStatus(change, "failed");
      return;
    }
    setStatus(change, "saved");
    // A list that never shows the change has one a later write replaced.
    window.setTimeout(
      () => discardPendingThreadChange(change),
      LAST_LIST_REFRESH_AT_MS,
    );
  };
  if (change.kind !== "reply") {
    void attempt();
    return;
  }
  const { threadId } = change.variables;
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
  usePendingThreadChangeStore.getState().add(change);
  send(change, save);
}

const saving = (): { readonly id: string; readonly status: "saving" } => ({
  id: crypto.randomUUID(),
  status: "saving",
});

/** `listedIds` are the thread's comments as its list has them now. */
export function sendPendingReply(
  variables: ReplyCommentVariables,
  listedIds: readonly string[],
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
      listedIds,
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
 * behind the thread's other replies, and `listedIds` are the thread's comments
 * now.
 */
export function retryPendingThreadChange(
  change: PendingThreadChange,
  listedIds: readonly string[],
  save: SaveThreadChange,
): void {
  const again: PendingThreadChange =
    change.kind === "reply"
      ? { ...change, status: "saving", listedIds }
      : { ...change, status: "saving" };
  discardPendingThreadChange(change);
  savePendingThreadChange(again, save);
}
