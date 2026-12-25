import {
  EPIC_NODE_LABELS,
  type CreatableArtifactKind,
} from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import { makeNodeComparator } from "@/lib/epic-sort";
import { memo, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet } from "react-native";
import type { Task } from "../../../../client";
import type { Remote } from "../../../../live/directory/rpc";
import { common, useAppearance } from "../../../appearance";
import {
  AppText,
  ContextMenu,
  EmptyState,
  Group,
  haptic,
  SkeletonRows,
  toast,
} from "../../../parts";
import { useBar, type BarButton, type MenuItem } from "../../../shell/bar";
import { useNavigator, useStage } from "../../../shell/navigator";
import type { Artifact, Records } from "../../records";
import { nestedRows } from "../../tree";
import { artifactMenu } from "../actions";
import { DeletedArtifacts } from "../Deleted";
import { KIND_SYMBOLS, KindSymbol } from "../kinds";
import { useTaskArtifacts, type TaskArtifacts } from "../live";
import { openArtifact } from "../open";
import { isTracked, StatusDot, statusItems, statusName } from "../status";
import {
  canCreateCanvas,
  canRestoreDeleted,
  createArtifact,
  useCanEdit,
} from "../writes";
import { useArtifactSearch, type ArtifactSearch } from "./search";
import { isChanged, useArtifactListView, viewMenu } from "./view";

const CREATABLE: readonly CreatableArtifactKind[] = [
  "spec",
  "ticket",
  "story",
  "review",
  "canvas",
];
const INDENT = 18;
/** Deeper rows keep this indent, so their titles stay readable. */
const DEEPEST = 6;

interface Line {
  readonly item: Artifact;
  readonly depth: number;
}

/** A task's artifacts, each under the one it belongs to. */
export function ArtifactList({
  remote,
  task,
}: {
  remote: Remote | null;
  task: Task;
}) {
  const go = useNavigator();
  const { computer } = useStage();
  const canEdit = useCanEdit(computer, task.id);
  const artifacts = useTaskArtifacts(remote, task);
  const { records, status } = artifacts;
  const [view, setView] = useArtifactListView(task.id);
  const [text, setText] = useState("");
  const [creating, setCreating] = useState(false);
  const { sort, kinds } = view;
  const search = useArtifactSearch(remote, task.id, text, kinds);
  const all = records?.artifacts;

  const tree = useMemo((): readonly Line[] => {
    if (all === undefined) return [];
    const compare = makeNodeComparator(sort);
    return nestedRows(
      all
        .filter(({ kind }) => kinds.length === 0 || kinds.includes(kind))
        .sort(compare),
    );
  }, [all, kinds, sort]);
  const matches = search.status === "ready" ? search.matches : null;
  const found = useMemo((): readonly Line[] => {
    if (matches === null || all === undefined) return [];
    const byId = new Map(all.map((item) => [item.id, item]));
    return matches.ids.flatMap((id) => {
      const item = byId.get(id);
      return item === undefined ? [] : [{ item, depth: 0 }];
    });
  }, [all, matches]);
  const searching = search.status !== "off";
  const lines = searching ? found : tree;

  async function create(kind: CreatableArtifactKind): Promise<void> {
    if (remote === null) return;
    haptic("tap");
    setCreating(true);
    try {
      const artifactId = await createArtifact(remote, task.id, kind);
      openArtifact(go, task, { artifactId, threadId: null });
    } catch {
      toast({ message: "Couldn’t create artifact.", tone: "error" });
    } finally {
      setCreating(false);
    }
  }
  const add: readonly BarButton[] =
    remote !== null && canEdit && records !== null
      ? [
          {
            label: "New artifact",
            symbol: "plus",
            disabled: creating,
            menu: CREATABLE.filter(
              (kind) => kind !== "canvas" || canCreateCanvas(remote),
            ).map((kind) => ({
              title: EPIC_NODE_LABELS[kind],
              symbol: KIND_SYMBOLS[kind],
              onPress: () => void create(kind),
            })),
          },
        ]
      : [];
  useBar({
    search:
      all === undefined || all.length === 0
        ? undefined
        : { placeholder: "Search artifacts…", onChange: setText },
    right: [
      {
        label: "View",
        symbol: "line.3.horizontal.decrease",
        badge: isChanged(view) || undefined,
        menu: [
          ...viewMenu(view, searching, setView),
          ...(remote !== null && canRestoreDeleted(remote)
            ? [
                {
                  title: "",
                  inline: true,
                  children: [
                    {
                      title: "Deleted artifacts",
                      symbol: "trash" as const,
                      onPress: () =>
                        go.push({
                          title: "Deleted artifacts",
                          render: () => (
                            <DeletedArtifacts remote={remote} task={task} />
                          ),
                        }),
                    },
                  ],
                },
              ]
            : []),
        ],
      },
      ...add,
    ],
  });

  return (
    <FlatList
      style={common.fill}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list}
      data={lines}
      extraData={canEdit}
      keyExtractor={(line) => line.item.id}
      initialNumToRender={14}
      maxToRenderPerBatch={10}
      windowSize={7}
      ListHeaderComponent={
        <Notice artifacts={artifacts} search={search} found={found.length} />
      }
      ListEmptyComponent={
        searching ? (
          <NoMatches search={search} />
        ) : (
          <Nothing status={status} filtered={kinds.length > 0} />
        )
      }
      renderItem={({ item: { item, depth } }) => (
        <ArtifactRow
          task={task}
          remote={remote}
          artifact={item}
          depth={Math.min(depth, DEEPEST)}
          records={records}
          canEdit={canEdit}
        />
      )}
    />
  );
}

const ArtifactRow = memo(function ArtifactRow({
  task,
  remote,
  artifact,
  depth,
  records,
  canEdit,
}: {
  task: Task;
  remote: Remote | null;
  artifact: Artifact;
  depth: number;
  records: Records | null;
  canEdit: boolean;
}) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const title = displayTitle(artifact.title, artifact.kind);
  const tracked = isTracked(artifact);
  const items: readonly MenuItem[] =
    remote === null || records === null
      ? []
      : [
          ...(tracked && canEdit
            ? [
                {
                  title: "Status",
                  symbol: "circle.dotted" as const,
                  children: statusItems(remote, task.id, artifact),
                },
              ]
            : []),
          ...artifactMenu({ go, remote, task, artifact, records, canEdit }),
        ];
  return (
    <ContextMenu items={items}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          EPIC_NODE_LABELS[artifact.kind],
          title,
          ...(tracked ? [statusName(artifact.status)] : []),
        ].join(", ")}
        onPress={() =>
          openArtifact(go, task, { artifactId: artifact.id, threadId: null })
        }
        style={({ pressed }) => [
          styles.row,
          { paddingLeft: 20 + depth * INDENT },
          pressed && { backgroundColor: colors.selected },
        ]}
      >
        <KindSymbol kind={artifact.kind} size={18} />
        <AppText kind="body" numberOfLines={1} style={styles.title}>
          {title}
        </AppText>
        <StatusDot artifact={artifact} />
      </Pressable>
    </ContextMenu>
  );
});

function noticeText(
  { status, records }: TaskArtifacts,
  search: ArtifactSearch,
  found: number,
): string | null {
  if (search.status === "ready") {
    if (search.notice !== null) return search.notice;
    return found > 0 && search.matches.truncated
      ? "More are available; refine your search."
      : null;
  }
  if (records === null || records.artifacts.length === 0) return null;
  if (status === "reconnecting")
    return "Reconnecting. These may be out of date.";
  return records.synced ? null : "Syncing artifacts…";
}

function Notice({
  artifacts,
  search,
  found,
}: {
  artifacts: TaskArtifacts;
  search: ArtifactSearch;
  found: number;
}) {
  const text = noticeText(artifacts, search, found);
  return text === null ? null : (
    <AppText
      kind="footnote"
      tone="muted"
      accessibilityLiveRegion="polite"
      style={styles.notice}
    >
      {text}
    </AppText>
  );
}

function Nothing({
  status,
  filtered,
}: {
  status: TaskArtifacts["status"];
  filtered: boolean;
}) {
  if (status === "loading")
    return (
      <Group>
        <SkeletonRows count={6} />
      </Group>
    );
  if (status === "failed")
    return (
      <EmptyState
        symbol="wifi.slash"
        title="Couldn’t load this task’s artifacts."
        detail="Reconnect to its computer, then open this again."
      />
    );
  return filtered ? (
    <EmptyState
      symbol="line.3.horizontal.decrease"
      title="No artifacts match this filter."
    />
  ) : (
    <EmptyState symbol="doc.text" title="No artifacts yet." />
  );
}

function NoMatches({ search }: { search: ArtifactSearch }) {
  switch (search.status) {
    case "off":
      return null;
    case "loading":
      return (
        <Group>
          <SkeletonRows count={4} />
        </Group>
      );
    case "unsupported":
      return (
        <EmptyState
          symbol="magnifyingglass"
          title="Search isn’t available on this host."
          detail="Update this device’s Traycer host to search artifacts."
        />
      );
    case "syncing":
      return (
        <EmptyState
          symbol="arrow.triangle.2.circlepath"
          title="Artifact search isn’t ready yet."
          detail="This task’s artifacts are still syncing to this device."
        />
      );
    case "failed":
      return (
        <EmptyState
          symbol="exclamationmark.triangle"
          title="Artifact search failed."
          action={{ label: "Retry", onPress: search.retry }}
        />
      );
    case "ready":
      return (
        <EmptyState
          symbol="magnifyingglass"
          title="No artifacts match your search."
          detail={
            search.matches.truncated
              ? "More results exist beyond the search limit - refine your query."
              : undefined
          }
        />
      );
  }
}

const styles = StyleSheet.create({
  list: { paddingTop: 6, paddingBottom: 28 },
  row: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingRight: 20,
    paddingVertical: 10,
  },
  title: { flex: 1 },
  notice: { textAlign: "center", paddingHorizontal: 24, paddingBottom: 8 },
});
