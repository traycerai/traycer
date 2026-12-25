import { countOpenThreads } from "@/lib/comments/comment-filter-utils";
import { displayTitle } from "@/lib/display-title";
import { useMemo } from "react";
import { FlatList, StyleSheet } from "react-native";
import type { Task } from "../../../client";
import type { Remote } from "../../../live/directory/rpc";
import { common } from "../../appearance";
import { EmptyState, Group, Row, SkeletonRows } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { KindSymbol } from "../artifacts/kinds";
import { useTaskArtifacts } from "../artifacts/live";
import type { Artifact, Records } from "../records";
import type { Thread } from "./threads";
import { ThreadList } from "./ThreadList";

interface Discussed {
  readonly artifact: Artifact;
  readonly open: number;
  readonly total: number;
  readonly lastAt: number;
}

/** The artifacts people commented on, last commented first. */
function discussed({ artifacts, threads }: Records): readonly Discussed[] {
  const byArtifact = new Map<string, Thread[]>();
  for (const thread of threads) {
    const own = byArtifact.get(thread.artifactId);
    if (own === undefined) byArtifact.set(thread.artifactId, [thread]);
    else own.push(thread);
  }
  return artifacts
    .flatMap((artifact) => {
      const own = byArtifact.get(artifact.id);
      if (own === undefined) return [];
      const lastAt = Math.max(
        ...own.map(({ createdAt, comments }) =>
          Math.max(createdAt, ...comments.map((comment) => comment.createdAt)),
        ),
      );
      const open = countOpenThreads(own);
      return [{ artifact, open, total: own.length, lastAt }];
    })
    .sort(
      (a, b) => Number(b.open > 0) - Number(a.open > 0) || b.lastAt - a.lastAt,
    );
}

/** Every comment thread of the task, by the artifact it is on. */
export function CommentPanel({
  remote,
  task,
}: {
  remote: Remote | null;
  task: Task;
}) {
  const go = useNavigator();
  const { status, records } = useTaskArtifacts(remote, task);
  const rows = useMemo(
    () => (records === null ? [] : discussed(records)),
    [records],
  );
  return (
    <FlatList
      style={common.fill}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.list}
      data={rows}
      keyExtractor={({ artifact }) => artifact.id}
      ListEmptyComponent={
        status === "loading" ? (
          <Group>
            <SkeletonRows count={4} />
          </Group>
        ) : status === "failed" ? (
          <EmptyState symbol="wifi.slash" title="Couldn’t load comments." />
        ) : (
          <EmptyState
            symbol="text.bubble"
            title="No comments yet"
            detail="Open an artifact to comment on it."
          />
        )
      }
      renderItem={({ item: { artifact, open, total } }) => (
        <Row
          title={displayTitle(artifact.title, artifact.kind)}
          subtitle={open > 0 ? `${open} open` : `${total} resolved`}
          leading={<KindSymbol kind={artifact.kind} size={19} />}
          trailing="chevron"
          onPress={() =>
            go.push({
              title: "Comments",
              render: () => <ThreadList task={task} artifactId={artifact.id} />,
            })
          }
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingTop: 6, paddingBottom: 28 },
});
