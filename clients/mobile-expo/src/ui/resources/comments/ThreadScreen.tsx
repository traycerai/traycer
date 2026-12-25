import {
  discardPendingThreadChange,
  pendingChangeOfComment,
  retryPendingThreadChange,
  sendPendingEdit,
  sendPendingReply,
  sendPendingResolve,
} from "@/lib/comments/pending-thread-changes";
import { threadQuotedText } from "@/lib/comments/thread-quoted-text";
import {
  usePendingThreadChanges,
  type PendingThreadChange,
} from "@/stores/comments/pending-thread-change-store";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { connectionOf } from "../../../live/sample/host/connection";
import { common, Loading, useAppearance } from "../../appearance";
import { Markdown } from "../../chat/Markdown";
import {
  AppText,
  EmptyState,
  haptic,
  IconButton,
  MenuButton,
  toast,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, useStage, type TaskRef } from "../../shell/navigator";
import { useTaskArtifacts } from "../artifacts/live";
import { openArtifact } from "../artifacts/open";
import { ago } from "../artifacts/time";
import { Avatar } from "./Avatar";
import { CommentField, Quote } from "./Composer";
import {
  commentContent,
  commentDraft,
  commentMarkdown,
  NEW_COMMENT,
} from "./content";
import { usePeople, useViewerId, type Person } from "./people";
import { revealThread } from "./reveal";
import { openSendThreads } from "./send";
import {
  listedThreads,
  numberedThreads,
  useThreads,
  type Comment,
} from "./threads";
import {
  changeSaver,
  CommentFailure,
  deleteComment,
  deleteThread,
  type ThreadPlace,
} from "./writes";

const NO_COMMENTS: readonly Comment[] = [];

export function ThreadScreen({
  task,
  artifactId,
  threadId,
}: {
  task: TaskRef;
  artifactId: string;
  threadId: string;
}) {
  const go = useNavigator();
  const { computer } = useStage();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const remote = connectionOf(computer);
  const { status, records } = useTaskArtifacts(remote, task);
  const artifact = records?.artifacts.find((item) => item.id === artifactId);
  const threads = useThreads(task.id, artifactId, records);
  const thread = threads.find((item) => item.threadId === threadId);
  const number = numberedThreads(threads).find(
    (item) => item.thread === thread,
  )?.number;
  const changes = usePendingThreadChanges(task.id, artifactId).filter(
    ({ variables }) => variables.threadId === threadId,
  );
  const viewer = useViewerId();
  const person = usePeople(task.id);
  const [editing, setEditing] = useState<Comment | null>(null);
  const list = useRef<FlatList<Comment>>(null);

  const listed = useMemo(
    () =>
      listedThreads(records, artifactId).find(
        (item) => item.threadId === threadId,
      )?.comments ?? NO_COMMENTS,
    [records, artifactId, threadId],
  );
  const save = useMemo(
    () => (remote === null ? null : changeSaver(remote)),
    [remote],
  );
  const kind = artifact?.kind;
  const place: ThreadPlace | null = useMemo(
    () =>
      kind === undefined
        ? null
        : { epicId: task.id, artifactType: kind, artifactId, threadId },
    [artifactId, kind, task.id, threadId],
  );
  const own = viewer !== null && thread?.data.createdByUserId === viewer;
  const resolved = thread?.resolved === true;
  const anchorKind = thread?.data.anchorKind;
  const anchored =
    kind !== undefined &&
    (kind === "file" ? anchorKind === "element" : anchorKind !== "artifact");
  // A file's own marks carry no numbers.
  const numbered = anchored && kind !== "file";

  function remove(removing: Promise<unknown>, gone: () => void): void {
    void removing.then(gone, (error: unknown) =>
      toast({
        message:
          error instanceof CommentFailure
            ? error.message
            : "Couldn’t delete comment.",
        tone: "error",
      }),
    );
  }

  const canWrite = place !== null && save !== null && remote !== null;
  useBar({
    title: number === undefined || !numbered ? "Comment" : `Comment ${number}`,
    right:
      thread === undefined
        ? []
        : [
            ...(own && canWrite
              ? [
                  {
                    label: resolved ? "Reopen" : "Resolve",
                    symbol: resolved
                      ? ("arrow.uturn.backward.circle" as const)
                      : ("checkmark.circle" as const),
                    onPress: () => {
                      haptic(resolved ? "tap" : "success");
                      sendPendingResolve(
                        { ...place, resolved: !resolved },
                        save,
                      );
                      if (!resolved) go.back();
                    },
                  },
                ]
              : []),
            {
              label: "More",
              symbol: "ellipsis" as const,
              menu: [
                ...(anchored
                  ? [
                      {
                        title: "Show in artifact",
                        symbol: "scope" as const,
                        onPress: () => {
                          if (revealThread(artifactId, threadId)) go.back();
                          else openArtifact(go, task, { artifactId, threadId });
                        },
                      },
                    ]
                  : []),
                {
                  title: "Send to chat",
                  symbol: "arrowshape.turn.up.right" as const,
                  onPress: () => {
                    if (artifact !== undefined)
                      openSendThreads(go, computer, task, artifact, [thread]);
                  },
                },
                ...(own && canWrite
                  ? [
                      {
                        title: "Delete thread",
                        symbol: "trash" as const,
                        destructive: true,
                        onPress: () =>
                          remove(deleteThread(remote, place), () => go.back()),
                      },
                    ]
                  : []),
              ],
            },
          ],
  });

  const count = thread?.comments.length ?? 0;
  const drawn = useRef(count);
  /** A new reply is on its way into the list, which has no height for it yet. */
  const arrived = useRef(false);
  useEffect(() => {
    arrived.current ||= count > drawn.current;
    drawn.current = count;
  }, [count]);

  if (thread === undefined || kind === undefined)
    return status === "loading" ? (
      <Loading label="Loading comment…" />
    ) : (
      <EmptyState symbol="text.bubble" title="This comment is gone." />
    );
  return (
    <View style={common.fill}>
      <FlatList
        ref={list}
        data={thread.comments}
        onContentSizeChange={(_, height) => {
          if (!arrived.current) return;
          arrived.current = false;
          list.current?.scrollToOffset({ offset: height, animated: true });
        }}
        keyExtractor={(comment) => comment.commentId}
        contentContainerStyle={styles.list}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        extraData={[changes, editing]}
        ListHeaderComponent={<Quote>{threadQuotedText(kind, thread)}</Quote>}
        renderItem={({ item }) => {
          const change = pendingChangeOfComment(changes, item.commentId);
          const mine =
            canWrite && change === null && item.author.userId === viewer;
          return (
            <CommentEntry
              comment={item}
              author={person(item.author)}
              change={change}
              editing={editing?.commentId === item.commentId}
              onEdit={mine ? () => setEditing(item) : null}
              onDelete={
                mine
                  ? () =>
                      remove(
                        deleteComment(remote, place, item.commentId),
                        () => undefined,
                      )
                  : null
              }
              onRetry={
                change === null || save === null
                  ? null
                  : () => retryPendingThreadChange(change, listed, save)
              }
            />
          );
        }}
      />
      {canWrite && (
        <KeyboardStickyView offset={{ closed: 0, opened: bottom }}>
          <View
            style={[
              styles.reply,
              {
                paddingBottom: Math.max(bottom, 10),
                backgroundColor: colors.sheet,
                borderTopColor: colors.border,
              },
            ]}
          >
            {editing !== null && (
              <View style={styles.editing}>
                <AppText kind="footnote" tone="muted" style={common.fill}>
                  Editing your comment
                </AppText>
                <IconButton
                  label="Cancel"
                  tone="accent"
                  onPress={() => setEditing(null)}
                />
              </View>
            )}
            <CommentField
              key={editing?.commentId ?? "reply"}
              placeholder={editing === null ? "Reply…" : "Edit comment…"}
              taskId={task.id}
              initial={
                editing === null ? NEW_COMMENT : commentDraft(editing.content)
              }
              autoFocus={editing !== null}
              busy={false}
              onSubmit={(draft) => {
                haptic("tap");
                const content = commentContent(draft);
                if (editing === null)
                  sendPendingReply({ ...place, content }, listed, save);
                else {
                  sendPendingEdit(
                    { ...place, commentId: editing.commentId, content },
                    editing.updatedAt,
                    save,
                  );
                  setEditing(null);
                }
                return Promise.resolve(true);
              }}
            />
          </View>
        </KeyboardStickyView>
      )}
    </View>
  );
}

const CommentEntry = memo(function CommentEntry({
  comment,
  author,
  change,
  editing,
  onEdit,
  onDelete,
  onRetry,
}: {
  comment: Comment;
  author: Person;
  change: PendingThreadChange | null;
  editing: boolean;
  onEdit: (() => void) | null;
  onDelete: (() => void) | null;
  onRetry: (() => void) | null;
}) {
  const edited =
    comment.updatedAt !== null && comment.updatedAt > comment.createdAt;
  return (
    <View style={[styles.entry, editing && common.pressed]}>
      <View style={styles.head}>
        <Avatar person={author} />
        <AppText
          kind="subhead"
          weight="600"
          numberOfLines={1}
          style={styles.name}
        >
          {author.name}
        </AppText>
        <AppText kind="caption" tone="muted" style={common.fill}>
          {ago(comment.createdAt) + (edited ? " (edited)" : "")}
        </AppText>
        {onEdit !== null && onDelete !== null && (
          <View style={styles.actions}>
            <MenuButton
              items={[
                { title: "Edit", symbol: "pencil", onPress: onEdit },
                {
                  title: "Delete",
                  symbol: "trash",
                  destructive: true,
                  onPress: onDelete,
                },
              ]}
            >
              <IconButton
                symbol="ellipsis"
                label="Comment actions"
                tone="muted"
                size={16}
                onPress={null}
              />
            </MenuButton>
          </View>
        )}
      </View>
      <Markdown text={commentMarkdown(comment.content)} selectable />
      {change?.status === "saving" && (
        <AppText kind="caption" tone="muted">
          Saving
        </AppText>
      )}
      {change?.status === "failed" && onRetry !== null && (
        <View style={styles.head}>
          <AppText kind="footnote" tone="error" style={common.fill}>
            The comment could not be saved.
          </AppText>
          <IconButton label="Retry" tone="accent" onPress={onRetry} />
          <IconButton
            label="Discard"
            tone="muted"
            onPress={() => discardPendingThreadChange(change)}
          />
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  list: { padding: 16, gap: 18 },
  entry: { gap: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flexShrink: 1 },
  /** Its touch area is taller than the line it stands on. */
  actions: { marginVertical: -9 },
  reply: {
    paddingHorizontal: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  editing: { flexDirection: "row", alignItems: "center", paddingLeft: 4 },
});
