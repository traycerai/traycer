import { FrameFullscreenContext } from "./frame-comment-surface-context";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useStore } from "zustand";
import {
  createThreadDraftStore,
  ThreadDraftContext,
  EMPTY_THREAD_DRAFT,
  withoutEdit,
  type CommentEditDraft,
} from "./thread-drafts";
import { MoreHorizontal, CheckCircle2, RotateCcw, Trash2 } from "lucide-react";
import { type JsonContent } from "@traycer/protocol/common/registry";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { cn } from "@/lib/utils";
import { PersonAvatar } from "@/components/identity/person-avatar";
import {
  useIsOutsideTask,
  usePersonIdentity,
} from "@/hooks/identity/use-person-identity";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useDeleteCommentForClient,
  useDeleteCommentThreadForClient,
  useEditCommentForClient,
  useReplyToCommentThreadForClient,
  useSetCommentThreadResolvedForClient,
} from "@/hooks/comments/use-comment-thread-mutations";
import { useCommentTargetStands } from "@/hooks/comments/use-comment-target-stands";
import {
  CommentComposer,
  type CommentComposerHandle,
  type CommentComposerProps,
} from "./comment-composer";
import { threadQuotedText } from "@/lib/comments/thread-quoted-text";
import { CommentThreadSendToChat } from "./comment-thread-send-to-chat";
import { ChangedCommentNotice } from "./changed-comment-notice";
import { CommentContent } from "./comment-content-renderer";
import { PendingCommentNotice } from "./pending-comment-notice";
import { useOpenedNonce } from "@/stores/comments/comment-threads-store";
import { usePendingComment } from "@/stores/comments/pending-comment-store";
import {
  discardPendingThreadChange,
  pendingChangeOfComment,
  retryPendingThreadChange,
  sendPendingEdit,
  sendPendingReply,
  sendPendingResolve,
  type SaveThreadChange,
} from "@/lib/comments/pending-thread-changes";
import {
  CHANGED_WHILE_EDITING,
  newerCommentText,
  type WrittenEdit,
} from "@/lib/comments/newer-comment-text";
import {
  pendingCommentText,
  SAVE_COMMENT_FAILED,
} from "@/lib/comments/pending-comment-text";
import {
  usePendingThreadChanges,
  type PendingThreadChange,
} from "@/stores/comments/pending-thread-change-store";
import "@/lib/composer/tiptap-json-content";

function useThreadDraft(
  threadId: string,
  changes: readonly PendingThreadChange[],
) {
  const [own] = useState(createThreadDraftStore);
  const store = useContext(ThreadDraftContext) ?? own;
  const draft = useStore(
    store,
    ({ threads }) => threads[threadId] ?? EMPTY_THREAD_DRAFT,
  );
  useEffect(() => {
    const { threads, update } = store.getState();
    const current = threads[threadId] ?? EMPTY_THREAD_DRAFT;
    const edits = new Map(current.edits);
    let isRestored = false;
    for (const change of changes) {
      if (change.kind !== "edit" || !change.returned) continue;
      const { variables, listed } = change;
      // The other card may have taken it, and typed on, before this runs. A box
      // that is open but untouched takes it, as its Save would drop it.
      const open = edits.get(variables.commentId);
      if (open !== undefined && open.typed !== null) continue;
      edits.set(variables.commentId, {
        typed: { content: variables.content, over: listed.content },
      });
      isRestored = true;
    }
    if (isRestored) update(threadId, { ...current, edits });
  }, [changes, store, threadId]);
  return { store, draft };
}

export interface CommentThreadCardProps {
  readonly epicId: string;
  /** The host serving the surface this card was mounted from - the Epic
   *  session's client under the sidebar. Passed rather than read here so the
   *  card stays mountable from a tile too (D15). */
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly artifactType: CommentArtifactKind;
  readonly artifactId: string;
  readonly thread: CommentThreadWire;
  /** On-canvas / on-page pin number for anchored canvas & HTML threads, or
   *  `null` for whole-artifact threads and non-pin artifact types. */
  readonly pinNumber: number | null;
  /** Logged-in user id; resolved upstream from the auth profile against the
   *  collaborators list. `null` while unresolved (rare; the sidebar should
   *  hide actions until it lands). */
  readonly currentUserId: string | null;
  /** True when the caller's role permits resolve / delete-thread. Author of
   *  the thread is always permitted regardless of role. */
  readonly canModerate: boolean;
  readonly isExpanded: boolean;
  readonly selecting?: boolean;
  readonly hasAnchor: boolean;
  readonly onExpandedChange: (next: boolean) => void;
  readonly onActivateAnchor: () => void;
}

/**
 * Thread body and actions for the comments sidebar.
 *
 * Layout:
 *   - quoted snapshot (italic, line-clamped) - frozen at thread creation
 *     time; never re-derived from the live document so anchor edits never
 *     mutate the visible quote
 *   - comments stack (oldest first) with per-comment edit / delete kebab
 *   - inline reply composer at the bottom (only when expanded)
 *   - "Anchor missing" badge when the parent reports `hasAnchor=false`
 *   - for a pending comment, the state of its save instead of the reply,
 *     edit, resolve and delete controls: the server may not have it yet
 *
 * A reply, an edit and a resolve show at the press and are saved from then on
 * (`lib/comments/pending-thread-changes.ts`). The mutation hooks invalidate
 * the list themselves.
 */
export function CommentThreadCard(props: CommentThreadCardProps) {
  const {
    epicId,
    hostClient,
    artifactType,
    artifactId,
    thread,
    pinNumber,
    currentUserId,
    canModerate,
    isExpanded,
    hasAnchor,
    onExpandedChange,
    onActivateAnchor,
  } = props;

  const replyMutation = useReplyToCommentThreadForClient(hostClient);
  const editMutation = useEditCommentForClient(hostClient);
  const deleteCommentMutation = useDeleteCommentForClient(hostClient);
  const deleteThreadMutation = useDeleteCommentThreadForClient(hostClient);
  const setResolvedMutation = useSetCommentThreadResolvedForClient(hostClient);

  // The card draws on without the index's answer; its writes wait for it.
  const writesBlocked = !useCommentTargetStands({
    epicId,
    artifactType,
    artifactId,
  });

  const replyHandleRef = useRef<CommentComposerHandle | null>(null);
  const isPending = usePendingComment(epicId, thread.threadId) !== null;
  const changes = usePendingThreadChanges(epicId, artifactId).filter(
    ({ variables }) => variables.threadId === thread.threadId,
  );
  const { store: draftStore, draft } = useThreadDraft(thread.threadId, changes);
  // Read as it is used: what was typed since the last render is in it too.
  const draftNow = () =>
    draftStore.getState().threads[thread.threadId] ?? EMPTY_THREAD_DRAFT;
  const updateDraft = (changed: Partial<typeof draft>): void =>
    draftStore
      .getState()
      .update(thread.threadId, { ...draftNow(), ...changed });
  const openEdit = (commentId: string, typed: WrittenEdit | null): void =>
    updateDraft({
      edits: new Map(draftNow().edits).set(commentId, { typed }),
    });
  const closeEdit = (commentId: string): void =>
    updateDraft({ edits: withoutEdit(draftNow().edits, commentId) });
  const saveChange: SaveThreadChange = (change) => {
    switch (change.kind) {
      case "reply":
        return replyMutation.mutateAsync(change.variables);
      case "edit":
        return editMutation.mutateAsync(change.variables);
      case "resolve":
        return setResolvedMutation.mutateAsync(change.variables);
    }
  };
  /** The thread's comments without the replies that are still on their way. */
  const listedComments = (): CommentThreadWire["comments"] =>
    thread.comments.filter(
      ({ commentId }) =>
        !changes.some(({ kind, id }) => kind === "reply" && id === commentId),
    );

  const returnedReply = changes.find(
    (change) => change.kind === "reply" && change.returned,
  );

  const isAuthor =
    currentUserId !== null && currentUserId === thread.data.createdByUserId;
  const canManageThread = isAuthor || canModerate;

  const handleReplySubmit = (content: JsonContent): Promise<void> => {
    sendPendingReply(
      { epicId, artifactType, artifactId, threadId: thread.threadId, content },
      listedComments(),
      saveChange,
    );
    updateDraft({ reply: null });
    replyHandleRef.current?.focus();
    return Promise.resolve();
  };

  const handleToggleResolved = (): void => {
    const resolving = !thread.resolved;
    sendPendingResolve(
      {
        epicId,
        artifactType,
        artifactId,
        threadId: thread.threadId,
        resolved: resolving,
      },
      saveChange,
    );
    // A resolved thread keeps its pin only while it is the open one
    // (`frame-comment-pins.tsx`), and outside comment mode nothing else on the
    // page closes it, so resolving closes it.
    if (resolving && isExpanded) onExpandedChange(false);
  };

  const handleDeleteThread = useCallback(() => {
    deleteThreadMutation.mutate({
      epicId,
      artifactType,
      artifactId,
      threadId: thread.threadId,
    });
  }, [deleteThreadMutation, epicId, artifactType, artifactId, thread.threadId]);

  const handleHeaderClick = useCallback(() => {
    if (!isExpanded) {
      onExpandedChange(true);
      onActivateAnchor();
      return;
    }
    onExpandedChange(false);
  }, [isExpanded, onExpandedChange, onActivateAnchor]);

  const quotedText = threadQuotedText(artifactType, thread);

  // A pin click (or any other activation) expands the card from outside the
  // sidebar's own scroll, so the list scrolls to the thread it just opened,
  // again for one that is open already, and not when another thread is opened.
  // Starts closed so a card that MOUNTS expanded scrolls too - a pin tap that
  // opens a closed panel selects the thread before its card exists.
  const openedNonce = useOpenedNonce(epicId, thread.threadId);
  const drawn = useRef<{
    readonly isExpanded: boolean;
    readonly openedNonce: number | null;
  }>({ isExpanded: false, openedNonce: null });
  const scrollOnOpening = useCallback(
    (node: HTMLElement | null): void => {
      const before = drawn.current;
      drawn.current = { isExpanded, openedNonce };
      if (!isExpanded) return;
      const openedAgain =
        openedNonce !== null && openedNonce !== before.openedNonce;
      if (!before.isExpanded || openedAgain)
        node?.scrollIntoView({ block: "nearest" });
    },
    [isExpanded, openedNonce],
  );

  return (
    <article
      ref={scrollOnOpening}
      data-slot="comment-thread-card"
      data-resolved={thread.resolved ? "true" : undefined}
      data-expanded={isExpanded ? "true" : undefined}
      className={cn(
        "group flex flex-col gap-2 rounded-md border border-border bg-card p-3 transition-colors",
        "data-[resolved=true]:border-border/70",
        isExpanded ? "ring-1 ring-ring/40" : "hover:bg-foreground/5",
      )}
    >
      <button
        type="button"
        // The card's expand/collapse control. Named as a slot because it is not
        // a `ui/button` and the coarse-pointer hit-slop rules address controls
        // by slot; its own box is a single line of meta text on a thread with no
        // quoted snapshot, well under the 44px touch target.
        data-slot="comment-thread-toggle"
        onClick={handleHeaderClick}
        aria-expanded={isExpanded}
        aria-controls={`comment-thread-body-${thread.threadId}`}
        className={cn(
          "flex w-full gap-2 text-left",
          quotedText.length > 0 ? "items-start" : "items-center",
        )}
      >
        {pinNumber !== null ? (
          <>
            <span className="sr-only">Pin {pinNumber}, </span>
            <span
              data-slot="comment-thread-pin"
              aria-hidden="true"
              className="inline-flex aspect-square min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-ui-xs leading-none font-medium text-primary-foreground tabular-nums"
            >
              {pinNumber}
            </span>
          </>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1 group-data-[resolved=true]:opacity-70">
          {quotedText.length > 0 ? (
            <span className="line-clamp-3 border-l-2 border-muted-foreground/40 pl-2 text-ui-xs text-muted-foreground italic">
              {quotedText}
            </span>
          ) : null}
          <CommentThreadMeta thread={thread} hasAnchor={hasAnchor} />
        </div>
      </button>

      <PendingCommentNotice
        epicId={epicId}
        threadId={thread.threadId}
        onReveal={onActivateAnchor}
      />

      {isExpanded ? (
        <div
          id={`comment-thread-body-${thread.threadId}`}
          className="flex flex-col gap-3 group-data-[resolved=true]:opacity-70"
        >
          <ul className="flex flex-col gap-3">
            {thread.comments.map((comment) => {
              const { commentId } = comment;
              const change = pendingChangeOfComment(changes, commentId);
              return (
                <CommentEntry
                  key={commentId}
                  comment={comment}
                  epicId={epicId}
                  hostClient={hostClient}
                  // A comment whose own save is still open takes no other change.
                  currentUserId={
                    isPending || change !== null ? null : currentUserId
                  }
                  writesBlocked={writesBlocked}
                  change={change}
                  edit={draft.edits.get(commentId) ?? null}
                  onStartEdit={() => openEdit(commentId, null)}
                  onTypeEdit={(typed) => {
                    if (draftNow().edits.has(commentId))
                      openEdit(commentId, typed);
                  }}
                  onCancelEdit={() => {
                    discardReturnedEdit(change);
                    closeEdit(commentId);
                  }}
                  onSubmitEdit={(content) => {
                    const typed =
                      draftNow().edits.get(commentId)?.typed ?? null;
                    discardReturnedEdit(change);
                    // An untouched box has nothing to save.
                    if (typed !== null)
                      sendPendingEdit(
                        {
                          epicId,
                          artifactType,
                          artifactId,
                          threadId: thread.threadId,
                          commentId,
                          content,
                        },
                        comment,
                        saveChange,
                      );
                    closeEdit(commentId);
                  }}
                  onDelete={() => {
                    deleteCommentMutation.mutate({
                      epicId,
                      artifactType,
                      artifactId,
                      threadId: thread.threadId,
                      commentId,
                    });
                  }}
                  onRetryChange={(failed) =>
                    retryPendingThreadChange(
                      failed,
                      listedComments(),
                      saveChange,
                    )
                  }
                />
              );
            })}
          </ul>

          {isPending ? null : (
            <>
              <CommentComposer
                ref={replyHandleRef}
                epicId={epicId}
                hostClient={hostClient}
                initialContent={null}
                sharedDraft={{
                  content: draft.reply,
                  dirty: draft.reply !== null,
                  pending: false,
                  onChange: (content, empty) =>
                    updateDraft({ reply: empty ? null : content }),
                }}
                placeholder="Reply…"
                focusOnMount={false}
                submitLabel="Reply"
                isPending={false}
                submitBlocked={writesBlocked}
                returned={returnedReplyDraft(returnedReply)}
                onSubmit={handleReplySubmit}
                onCancel={null}
                leadingActions={null}
                className={undefined}
              />

              <CommentThreadFooter
                share={
                  props.selecting ? null : (
                    <CommentThreadSendToChat
                      epicId={epicId}
                      artifactId={artifactId}
                      artifactKind={artifactType}
                      threads={[thread]}
                      onQuoted={null}
                    />
                  )
                }
                canManage={canManageThread}
                resolved={thread.resolved}
                resolveDisabled={threadResolveDisabled(writesBlocked, changes)}
                deleteDisabled={writesBlocked || deleteThreadMutation.isPending}
                onResolve={handleToggleResolved}
                onDelete={handleDeleteThread}
              />
            </>
          )}
        </div>
      ) : null}
    </article>
  );
}

function returnedReplyDraft(
  change: PendingThreadChange | undefined,
): CommentComposerProps["returned"] {
  return change?.kind === "reply"
    ? {
        content: change.variables.content,
        onTaken: () => discardPendingThreadChange(change),
      }
    : null;
}

function threadResolveDisabled(
  writesBlocked: boolean,
  changes: readonly PendingThreadChange[],
): boolean {
  return (
    writesBlocked ||
    changes.some(
      ({ kind, status }) => kind === "resolve" && status === "saving",
    )
  );
}

function CommentThreadMeta(props: {
  readonly thread: CommentThreadWire;
  readonly hasAnchor: boolean;
}) {
  const { comments, data, resolved } = props.thread;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
      <span>
        {comments.length} comment
        {comments.length === 1 ? "" : "s"}
      </span>
      {data.anchorKind === "artifact" && data.artboard !== undefined ? (
        <span className="max-w-full truncate">{data.artboard}</span>
      ) : null}
      {resolved ? (
        <Badge variant="secondary" className="h-4" size="sm">
          Resolved
        </Badge>
      ) : null}
      {props.hasAnchor ? null : (
        <Badge variant="outline" className="h-4" size="sm">
          Anchor missing
        </Badge>
      )}
    </div>
  );
}

interface ThreadActionsProps {
  readonly share: ReactNode;
  readonly canManage: boolean;
  readonly resolved: boolean;
  readonly resolveDisabled: boolean;
  readonly deleteDisabled: boolean;
  readonly onResolve: () => void;
  readonly onDelete: () => void;
}

function CommentThreadFooter(props: ThreadActionsProps) {
  return (
    <footer className="flex flex-wrap items-center justify-end gap-2">
      {props.share}
      {props.canManage ? (
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={props.onResolve}
            disabled={props.resolveDisabled}
          >
            {props.resolved ? (
              <>
                <RotateCcw className="size-4" />
                Reopen
              </>
            ) : (
              <>
                <CheckCircle2 className="size-4" />
                Resolve
              </>
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onDelete}
            disabled={props.deleteDisabled}
            aria-label="Delete thread"
          >
            <Trash2 className="size-4" />
          </Button>
        </>
      ) : null}
    </footer>
  );
}

function discardReturnedEdit(change: PendingThreadChange | null): void {
  if (change?.kind === "edit" && change.returned)
    discardPendingThreadChange(change);
}

type CommentEntryData = CommentThreadWire["comments"][number];

interface CommentEntryProps {
  readonly comment: CommentEntryData;
  readonly epicId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly currentUserId: string | null;
  /** Nothing about the comment can be saved for now. */
  readonly writesBlocked: boolean;
  /** The reply or edit of this comment that the thread list does not have yet. */
  readonly change: PendingThreadChange | null;
  /** The comment's open edit box, `null` while it is closed. */
  readonly edit: CommentEditDraft | null;
  readonly onStartEdit: () => void;
  readonly onTypeEdit: (typed: WrittenEdit) => void;
  readonly onCancelEdit: () => void;
  readonly onSubmitEdit: (content: JsonContent) => void;
  readonly onDelete: () => void;
  readonly onRetryChange: (change: PendingThreadChange) => void;
}

/** What a reply or an edit says of its save, and what can be done about it. */
function ThreadChangeNotice(props: {
  readonly change: PendingThreadChange;
  readonly retryDisabled: boolean;
  readonly onRetry: (change: PendingThreadChange) => void;
}) {
  const { change } = props;
  if (change.status === "saved" || (change.kind === "edit" && change.returned))
    return null;
  if (change.status === "saving")
    return (
      <p role="status" className="text-ui-xs text-muted-foreground">
        {pendingCommentText({ state: "saving" })}
      </p>
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p role="alert" className="text-ui-xs text-destructive">
        {SAVE_COMMENT_FAILED}
      </p>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.retryDisabled}
          onClick={() => props.onRetry(change)}
        >
          Retry
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => discardPendingThreadChange(change)}
        >
          Discard
        </Button>
      </div>
    </div>
  );
}

interface CommentEditBoxProps extends Pick<
  CommentEntryProps,
  | "comment"
  | "epicId"
  | "hostClient"
  | "writesBlocked"
  | "onTypeEdit"
  | "onCancelEdit"
  | "onSubmitEdit"
> {
  readonly typed: WrittenEdit | null;
  readonly ref: Ref<CommentComposerHandle>;
}

/**
 * The comment's edit box. Untouched, it shows the comment as it is by now. Text
 * typed over a comment that was changed since stays, below the newer text.
 */
function CommentEditBox({
  comment: { content },
  epicId,
  hostClient,
  writesBlocked,
  typed,
  onTypeEdit,
  onCancelEdit,
  onSubmitEdit,
  ref,
}: CommentEditBoxProps) {
  const newer = typed === null ? null : newerCommentText(typed, content);
  return (
    <>
      {newer === null ? null : (
        <ChangedCommentNotice
          text={CHANGED_WHILE_EDITING}
          content={newer}
          actions={null}
        />
      )}
      <CommentComposer
        ref={ref}
        epicId={epicId}
        hostClient={hostClient}
        initialContent={content}
        sharedDraft={{
          content: typed?.content ?? content,
          dirty: typed !== null,
          pending: false,
          // Where the comment has what was typed so far, as after a save whose
          // answer was lost, typing goes on over the comment as it is.
          onChange: (next) =>
            onTypeEdit({
              content: next,
              over: typed === null || newer === null ? content : typed.over,
            }),
        }}
        placeholder="Edit comment…"
        focusOnMount={false}
        submitLabel="Save"
        isPending={false}
        submitBlocked={writesBlocked}
        onSubmit={(next) => {
          onSubmitEdit(next);
          return Promise.resolve();
        }}
        onCancel={onCancelEdit}
        leadingActions={null}
        className={undefined}
      />
    </>
  );
}

function CommentEntry(props: CommentEntryProps) {
  const fullscreenContainer = useContext(FrameFullscreenContext);
  const {
    comment,
    currentUserId,
    writesBlocked,
    edit,
    change,
    onStartEdit,
    onDelete,
  } = props;
  const editBox = useRef<CommentComposerHandle | null>(null);
  const editChosen = useRef(false);

  const isCommentAuthor =
    currentUserId !== null && currentUserId === comment.author.userId;
  const author = usePersonIdentity(comment.author.userId);
  const authorLabel =
    author?.displayName ??
    comment.author.fallbackHandle ??
    comment.author.userId;
  const isOutsideTask = useIsOutsideTask(comment.author.userId);

  return (
    <li className="flex flex-col gap-1.5" data-slot="comment-entry">
      <header className="flex items-center gap-2">
        <PersonAvatar
          userId={comment.author.userId}
          name={authorLabel}
          avatarUrl={author?.avatarUrl ?? null}
          size="sm"
        />
        <span className="truncate text-ui-sm font-medium">{authorLabel}</span>
        {isOutsideTask ? (
          <Badge variant="muted" size="xs">
            Not in this task
          </Badge>
        ) : null}
        <time
          className="text-ui-xs text-muted-foreground"
          dateTime={new Date(comment.createdAt).toISOString()}
        >
          {formatRelativeTime(comment.createdAt)}
        </time>
        {comment.updatedAt !== null && comment.updatedAt > comment.createdAt ? (
          <span className="text-ui-xs text-muted-foreground">(edited)</span>
        ) : null}
        {isCommentAuthor ? (
          <DropdownMenu modal={fullscreenContainer === null}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="ml-auto size-6"
                aria-label="Comment actions"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              container={fullscreenContainer}
              // The closing menu gives the focus to its button, which would
              // take it from an edit box that had it already.
              onCloseAutoFocus={(event) => {
                if (!editChosen.current) return;
                editChosen.current = false;
                event.preventDefault();
                editBox.current?.focusEnd();
              }}
            >
              <DropdownMenuItem
                onSelect={() => {
                  editChosen.current = true;
                  // Chosen again, it must not take back what was typed.
                  if (edit === null) onStartEdit();
                }}
              >
                Edit
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={writesBlocked}
                onSelect={onDelete}
              >
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>
      {edit !== null ? (
        <CommentEditBox
          ref={editBox}
          comment={comment}
          epicId={props.epicId}
          hostClient={props.hostClient}
          writesBlocked={writesBlocked}
          typed={edit.typed}
          onTypeEdit={props.onTypeEdit}
          onCancelEdit={props.onCancelEdit}
          onSubmitEdit={props.onSubmitEdit}
        />
      ) : (
        <CommentContent content={comment.content} className={undefined} />
      )}
      {change === null ? null : (
        <ThreadChangeNotice
          change={change}
          retryDisabled={writesBlocked}
          onRetry={props.onRetryChange}
        />
      )}
    </li>
  );
}

/**
 * Approximate `now - timestamp` formatter used by both the sidebar and the
 * hover popover. Keeps the bundle small (no `date-fns` for one helper) and
 * aligns with the granularity Views uses ("just now / 5m / 2h / 3d / Apr 12").
 */
function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diff = Math.max(0, now - timestamp);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const date = new Date(timestamp);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
