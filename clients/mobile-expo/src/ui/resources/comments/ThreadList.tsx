import {
  filterThreadsByStatus,
  type CommentThreadStatusFilter,
} from "@/lib/comments/comment-filter-utils";
import { commentDraftText } from "@/lib/comments/comment-draft-text";
import { threadQuotedText } from "@/lib/comments/thread-quoted-text";
import { memo, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { connectionOf } from "../../../live/sample/host/connection";
import { common, Loading, useAppearance } from "../../appearance";
import { AppText, EmptyState, Segmented } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, useStage, type TaskRef } from "../../shell/navigator";
import { useTaskArtifacts } from "../artifacts/live";
import { ago } from "../artifacts/time";
import type { Artifact } from "../records";
import { Avatar } from "./Avatar";
import { usePeople, type Person } from "./people";
import { openSendThreads } from "./send";
import { numberedThreads, useThreads, type NumberedThread } from "./threads";
import { ThreadScreen } from "./ThreadScreen";

const FILTERS = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
] as const;

const EMPTY: Readonly<Record<CommentThreadStatusFilter, string>> = {
  open: "No open comments",
  resolved: "No resolved comments",
  all: "No comments yet",
};

type Entry =
  | { readonly kind: "heading"; readonly title: string }
  | { readonly kind: "thread"; readonly item: NumberedThread };

function placeOf(
  artifact: Artifact,
  { data }: NumberedThread["thread"],
): string | null {
  if (artifact.kind !== "canvas") return null;
  if (data.anchorKind === "canvas-point") return "Pinned on canvas";
  if (data.artboard === undefined) return "Whole canvas";
  return data.artboard.split("/").at(-1) ?? data.artboard;
}

/** The threads of a canvas read best by the board they are on. */
function entriesOf(
  artifact: Artifact,
  threads: readonly NumberedThread[],
): readonly Entry[] {
  const groups = new Map<string | null, Entry[]>();
  for (const item of threads) {
    const place = placeOf(artifact, item.thread);
    const group = groups.get(place) ?? [];
    groups.set(place, group);
    group.push({ kind: "thread", item });
  }
  return [...groups].flatMap(([title, group]): readonly Entry[] =>
    title === null ? group : [{ kind: "heading", title }, ...group],
  );
}

export function ThreadList({
  task,
  artifactId,
}: {
  task: TaskRef;
  artifactId: string;
}) {
  const go = useNavigator();
  const { computer } = useStage();
  const { status, records } = useTaskArtifacts(connectionOf(computer), task);
  const artifact = records?.artifacts.find((item) => item.id === artifactId);
  const threads = useThreads(task.id, artifactId, records);
  const person = usePeople(task.id);
  const [filter, setFilter] = useState<CommentThreadStatusFilter>("open");
  const entries = useMemo(() => {
    if (artifact === undefined) return [];
    const shown = new Set(filterThreadsByStatus(threads, filter));
    return entriesOf(
      artifact,
      numberedThreads(threads).filter(({ thread }) => shown.has(thread)),
    );
  }, [artifact, filter, threads]);
  const sendable =
    artifact === undefined
      ? []
      : entries.flatMap((entry) =>
          entry.kind === "thread" && entry.item.thread.comments.length > 0
            ? [entry.item.thread]
            : [],
        );
  useBar({
    right:
      artifact === undefined || sendable.length === 0
        ? []
        : [
            {
              label: "Send to chat",
              symbol: "arrowshape.turn.up.right",
              onPress: () =>
                openSendThreads(go, computer, task, artifact, sendable),
            },
          ],
  });
  if (artifact === undefined)
    return status === "loading" ? (
      <Loading label="Loading comments…" />
    ) : (
      <EmptyState
        symbol="text.bubble"
        title={
          status === "failed"
            ? "Comments couldn’t be loaded."
            : "Artifact unavailable."
        }
        detail={
          status === "failed" ? "This doesn’t mean there are none." : undefined
        }
      />
    );
  return (
    <FlatList
      data={entries}
      keyExtractor={(entry) =>
        entry.kind === "heading"
          ? `heading:${entry.title}`
          : entry.item.thread.threadId
      }
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <Segmented
          label="Show"
          options={FILTERS}
          value={filter}
          onChange={setFilter}
        />
      }
      ListEmptyComponent={
        <EmptyState
          symbol="text.bubble"
          title={EMPTY[filter]}
          detail={
            filter === "resolved"
              ? undefined
              : artifact.kind === "canvas"
                ? "Canvases can be commented on in the desktop app."
                : artifact.kind === "html"
                  ? "Choose Add comment in the page’s menu, then tap what it is about."
                  : "Hold a paragraph to comment on it."
          }
        />
      }
      renderItem={({ item: entry }) =>
        entry.kind === "heading" ? (
          <AppText kind="footnote" tone="muted" style={styles.heading}>
            {entry.title}
          </AppText>
        ) : (
          <ThreadCard
            numbered={entry.item}
            pinned={artifact.kind === "html" || artifact.kind === "canvas"}
            quote={threadQuotedText(artifact.kind, entry.item.thread)}
            author={person(entry.item.thread.comments[0]?.author ?? NOBODY)}
            onOpen={(threadId) =>
              go.push({
                title: "Comment",
                render: () => (
                  <ThreadScreen
                    task={task}
                    artifactId={artifactId}
                    threadId={threadId}
                  />
                ),
              })
            }
          />
        )
      }
    />
  );
}

const NOBODY = { userId: "", fallbackHandle: null };

const ThreadCard = memo(function ThreadCard({
  numbered: { thread, number },
  pinned,
  quote,
  author,
  onOpen,
}: {
  numbered: NumberedThread;
  pinned: boolean;
  quote: string;
  author: Person;
  onOpen: (threadId: string) => void;
}) {
  const { colors } = useAppearance();
  const { comments, resolved } = thread;
  const first = comments.at(0);
  const replies = comments.length - 1;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onOpen(thread.threadId)}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: colors.row },
        pressed && common.pressed,
      ]}
    >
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
        <AppText kind="caption" tone="muted">
          {ago(thread.createdAt)}
        </AppText>
        {pinned && (
          <View style={[styles.pin, { backgroundColor: colors.primary }]}>
            <AppText kind="caption" tone="onPrimary" weight="600">
              {number}
            </AppText>
          </View>
        )}
      </View>
      {quote !== "" && (
        <AppText
          kind="footnote"
          tone="muted"
          numberOfLines={2}
          style={[styles.quote, { borderLeftColor: colors.border }]}
        >
          {quote}
        </AppText>
      )}
      {first !== undefined && (
        <AppText kind="body" numberOfLines={3}>
          {commentDraftText(first.content)}
        </AppText>
      )}
      {(replies > 0 || resolved) && (
        <AppText kind="footnote" tone={resolved ? "success" : "muted"}>
          {[
            replies > 0
              ? `${replies} ${replies === 1 ? "reply" : "replies"}`
              : null,
            resolved ? "Resolved" : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </AppText>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  list: { padding: 16, paddingBottom: 40, gap: 10 },
  heading: { paddingTop: 10, paddingLeft: 4 },
  card: { borderRadius: 16, borderCurve: "continuous", padding: 14, gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flex: 1 },
  pin: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  quote: { borderLeftWidth: 3, paddingLeft: 10 },
});
