import {
  buildGitModuleGroups,
  type GitModuleGroup,
} from "@/lib/git/git-repo-tree";
import { gitBundleGroupLabel } from "@/lib/git/git-diff-tile";
import { sumGitFileStats } from "@/lib/git/file-stats";
import { buildGitFileRowMetadata } from "@/lib/git/panel-file-rendering";
import {
  splitPathMatchRanges,
  type HighlightRanges,
} from "@/lib/git/path-highlight";
import { getBasename } from "@/lib/path/cross-platform-path";
import { relativeTimeInSentence, useSampledNow } from "@/lib/relative-time";
import {
  selectGitPanelEpicState,
  useGitPanelStore,
} from "@/stores/epics/git-panel-store";
import type { GitDiffBundleGroup } from "@/stores/epics/canvas/types";
import type {
  GitChangedFile,
  GitWatcherStatus,
} from "@traycer/protocol/host/git-schemas";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { Task } from "../../../client";
import { common, useAppearance } from "../../appearance";
import {
  AppText,
  Chip,
  ContextMenu,
  EmptyState,
  IconButton,
  SearchField,
  SkeletonRows,
  Symbol,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { FileIcon } from "../files/FileIcon";
import { FileScreen, pathItems } from "../files/FileScreen";
import { badgeTone, useDelayed } from "../files/FileTree";
import {
  noStatus,
  openGitStatus,
  type GitSnapshot,
  type GitStatus,
  type GitStatusConnection,
} from "../files/git-status";
import { useConnection } from "../files/live";
import { RootButton } from "../files/RootPicker";
import { rootLabel, rootUsable, type Root } from "../files/roots";
import { sampleStatus } from "../files/sample";
import type { Live } from "../read";
import { BundleScreen } from "./BundleScreen";
import {
  changeRows,
  onlyModule,
  type ChangeRow,
  type ChangeView,
} from "./change-rows";
import { FileDiffScreen, Stats, type ChangeSeed } from "./FileDiffScreen";
import { useGitRoots } from "./useGitRoots";

const FILTER_DELAY_MS = 150;
const SAMPLE_HOST = "sample";

/** The Git changes in the folders a task works in. */
export function Changes({ remote, task }: { remote: Live | null; task: Task }) {
  const hostId = remote?.hostId ?? SAMPLE_HOST;
  const saved = useGitPanelStore(
    (state) => selectGitPanelEpicState(task.id)(state).selectedRepo,
  );
  const select = useGitPanelStore((state) => state.setSelectedRepo);
  const { roots, root, choosing, counts, reload } = useGitRoots(
    remote,
    task,
    saved?.hostId === hostId ? saved.rootRunningDir : null,
  );
  if (roots.status === "loading") return <SkeletonRows count={8} />;
  if (roots.status === "error")
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load folders"
        detail={roots.message}
        action={{ label: "Retry", onPress: reload }}
      />
    );
  if (!root) {
    if (choosing || roots.data.some((item) => item.state === "checking"))
      return <SkeletonRows count={8} />;
    return roots.data.length ? (
      <EmptyState
        symbol="questionmark.folder"
        title="Git folders unavailable"
        detail="None of the folders in this agent could be read. They may have been moved or deleted."
        action={{ label: "Retry", onPress: reload }}
      />
    ) : (
      <EmptyState
        symbol="arrow.triangle.branch"
        title="No Git folders on this computer"
        action={{ label: "Retry", onPress: reload }}
      />
    );
  }
  return (
    <>
      <RootButton
        roots={roots.data.filter(
          (item) => rootUsable(item) || item.path === root.path,
        )}
        root={root}
        counts={counts}
        onSelect={(next) =>
          select(task.id, {
            hostId,
            rootRunningDir: next.path,
            repoRoot: next.path,
          })
        }
      />
      <RepoChanges key={root.path} remote={remote} task={task} root={root} />
    </>
  );
}

function RepoChanges({
  remote,
  task,
  root,
}: {
  remote: Live | null;
  task: Task;
  root: Root;
}) {
  const { value, connection } = useConnection<GitStatus, GitStatusConnection>({
    remote,
    subject: root.path,
    initial: noStatus,
    open: (source, emit) => openGitStatus(source, root.path, emit),
  });
  const snapshot = remote ? value.snapshot : sampleStatus;
  const layout = useGitPanelStore(
    (state) => selectGitPanelEpicState(task.id)(state).listLayout,
  );
  const setLayout = useGitPanelStore((state) => state.setListLayout);
  const refresh = useCallback(() => connection?.refresh(), [connection]);
  useBar({
    right: [
      {
        // The panel's own menu beside it is the "…" one.
        label: "Changes view",
        symbol: layout === "tree" ? "list.bullet.indent" : "list.bullet",
        menu: [
          {
            title: "List",
            symbol: "list.bullet",
            selected: layout === "sections",
            onPress: () => setLayout(task.id, "sections"),
          },
          {
            title: "Tree",
            symbol: "list.bullet.indent",
            selected: layout === "tree",
            onPress: () => setLayout(task.id, "tree"),
          },
          {
            title: "",
            inline: true,
            children: [
              {
                title: "Refresh",
                symbol: "arrow.clockwise",
                disabled: value.refreshing,
                onPress: refresh,
              },
            ],
          },
        ],
      },
    ],
  });
  if (!snapshot)
    return value.error === null ? (
      <SkeletonRows count={8} />
    ) : (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load changes"
        detail={value.error}
        action={{ label: "Retry", onPress: refresh, busy: value.refreshing }}
      />
    );
  return (
    <>
      <WatcherNotice watcher={value.watcher} />
      {value.error !== null && (
        <AppText
          kind="footnote"
          tone="notice"
          accessibilityRole="alert"
          style={styles.notice}
        >
          {value.error}
        </AppText>
      )}
      <ChangeList
        remote={remote}
        root={root}
        snapshot={snapshot}
        checkedAt={value.checkedAt}
        tree={layout === "tree"}
        refreshing={value.refreshing}
        onRefresh={refresh}
      />
    </>
  );
}

const watcherText: Partial<Record<GitWatcherStatus["state"], string>> = {
  "degraded-capacity":
    "This computer is out of filesystem watches, so Git changes refresh on a timer instead of instantly. Raising the system watch limit restores live updates - they resume on their own once watches free up.",
  "degraded-error":
    "The filesystem watcher stopped, so Git changes refresh on a timer instead of instantly. Everything stays accurate, just slower to appear. Restarting the host restores live updates.",
};

function WatcherNotice({ watcher }: { watcher: GitWatcherStatus | null }) {
  const text = watcher && watcherText[watcher.state];
  if (!text) return null;
  return (
    <View style={styles.watcher}>
      <Chip
        label="Periodic refresh"
        symbol="timer"
        tone="muted"
        onPress={() =>
          Alert.alert(
            "Periodic refresh",
            watcher.detail === null ? text : `${text}\n\n${watcher.detail}`,
          )
        }
      />
    </View>
  );
}

function ChangeList({
  remote,
  root,
  snapshot,
  checkedAt,
  tree,
  refreshing,
  onRefresh,
}: {
  remote: Live | null;
  root: Root;
  snapshot: GitSnapshot;
  checkedAt: number | null;
  tree: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const navigator = useNavigator();
  const now = useSampledNow();
  const [query, setQuery] = useState("");
  const [showClean, setShowClean] = useState(false);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const needle = useDelayed(query, FILTER_DELAY_MS);
  const model = useMemo(
    () =>
      buildGitModuleGroups({
        root: {
          repoRoot: root.path,
          label: rootLabel(root),
          branch: snapshot.branch,
          headSha: snapshot.headSha,
          files: snapshot.files,
          repoState: snapshot.repoState,
          repoMode: snapshot.repoMode,
        },
        submodules: snapshot.submodules,
      }),
    [root, snapshot],
  );
  const rows = useMemo(() => {
    const view: ChangeView = { query: needle, tree, showClean, toggled };
    return changeRows(model, view);
  }, [model, needle, tree, showClean, toggled]);

  const latest = useRef({ snapshot, rows });
  useEffect(() => {
    latest.current = { snapshot, rows };
  }, [snapshot, rows]);
  const press = useCallback(
    (drawn: ChangeRow) => {
      // A row keeps what it was drawn with for as long as it looks the same.
      const row =
        latest.current.rows.find(({ key }) => key === drawn.key) ?? drawn;
      if (row.kind === "clean") setShowClean((shown) => !shown);
      if (
        row.kind === "module" ||
        row.kind === "section" ||
        row.kind === "folder"
      )
        setToggled((held) => new Map(held).set(row.key, !row.open));
      if (row.kind !== "file") return;
      const { file, module } = row;
      const runningDir = module.repoRoot;
      if (runningDir === null) return;
      navigator.push({
        title: getBasename(file.path),
        render: () => (
          <FileDiffScreen
            remote={remote}
            runningDir={runningDir}
            filePath={file.path}
            stage={file.stage}
            seed={seedOf(module, latest.current.snapshot)}
          />
        ),
      });
    },
    [navigator, remote],
  );
  const openGroup = useCallback(
    (module: GitModuleGroup, group: GitDiffBundleGroup) => {
      const runningDir = module.repoRoot;
      if (runningDir === null) return;
      navigator.push({
        title: gitBundleGroupLabel(group),
        render: () => (
          <BundleScreen
            remote={remote}
            runningDir={runningDir}
            group={group}
            seed={seedOf(module, latest.current.snapshot)}
          />
        ),
      });
    },
    [navigator, remote],
  );

  const single = onlyModule(model);
  if (!needle.trim() && model.modules.every((module) => module.clean))
    return (
      <EmptyState
        symbol="arrow.triangle.branch"
        title="No changes"
        detail={
          checkedAt === null
            ? undefined
            : `Last updated ${relativeTimeInSentence(checkedAt, now)}`
        }
        action={{ label: "Refresh", onPress: onRefresh, busy: refreshing }}
      />
    );
  return (
    <>
      {(single === null || single.files.length > 0) && (
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={
            single ? "Filter files…" : "Filter submodules and files…"
          }
          style={styles.search}
        />
      )}
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
        initialNumToRender={18}
        windowSize={9}
        refreshing={refreshing}
        onRefresh={onRefresh}
        ListEmptyComponent={
          <EmptyState
            symbol="magnifyingglass"
            title="No changed files match"
            detail={`“${needle.trim()}”`}
            action={{ label: "Clear filter", onPress: () => setQuery("") }}
          />
        }
        renderItem={({ item }) => (
          <ChangeItem
            row={item}
            remote={remote}
            onPress={press}
            onOpenGroup={openGroup}
            onRefresh={onRefresh}
          />
        )}
      />
    </>
  );
}

function seedOf(module: GitModuleGroup, snapshot: GitSnapshot): ChangeSeed {
  return {
    files: [...module.files],
    headSha: module.kind === "root" ? snapshot.headSha : "",
    branch: module.headKind === "branch" ? module.headLabel : null,
  };
}

interface ItemProps {
  row: ChangeRow;
  remote: Live | null;
  onPress: (row: ChangeRow) => void;
  onOpenGroup: (module: GitModuleGroup, group: GitDiffBundleGroup) => void;
  onRefresh: () => void;
}

const ChangeItem = memo(function ChangeItem({
  row,
  remote,
  onPress,
  onOpenGroup,
  onRefresh,
}: ItemProps) {
  const { colors } = useAppearance();
  switch (row.kind) {
    case "banner":
      return (
        <View style={styles.banner}>
          <AppText kind="footnote" tone="notice" style={common.fill}>
            {row.text}
          </AppText>
          {row.slow && <Chip label="Slow updates" tone="muted" />}
        </View>
      );
    case "empty":
      return row.unavailable ? (
        <View style={styles.banner}>
          <AppText kind="subhead" tone="muted" style={common.fill}>
            Submodule details unavailable
          </AppText>
          <Chip label="Retry" onPress={onRefresh} />
        </View>
      ) : (
        <AppText kind="subhead" tone="muted" style={styles.none}>
          No changes
        </AppText>
      );
    case "module":
      return <ModuleHead row={row} onPress={() => onPress(row)} />;
    case "section": {
      const total = sumGitFileStats(row.files);
      const label = gitBundleGroupLabel(row.group);
      return (
        <View style={styles.section}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: row.open }}
            accessibilityLabel={`${label}, ${row.files.length}`}
            onPress={() => onPress(row)}
            style={styles.sectionPress}
          >
            <Chevron open={row.open} />
            <AppText kind="subhead" weight="600">
              {label}
            </AppText>
            <AppText kind="footnote" tone="muted" style={common.fill}>
              {row.files.length}
            </AppText>
            <Stats insertions={total.insertions} deletions={total.deletions} />
          </Pressable>
          <IconButton
            symbol="rectangle.stack"
            size={17}
            tone="muted"
            label={`Open all, ${label}`}
            onPress={() => onOpenGroup(row.module, row.group)}
          />
        </View>
      );
    }
    case "folder":
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: row.open }}
          onPress={() => onPress(row)}
          style={({ pressed }) => [
            styles.row,
            { paddingLeft: indent(row.depth) },
            pressed && { backgroundColor: colors.selected },
          ]}
        >
          <Chevron open={row.open} />
          <Symbol name="folder.fill" size={16} color={colors.muted} />
          <AppText
            kind="callout"
            numberOfLines={1}
            ellipsizeMode="middle"
            style={common.fill}
          >
            {row.name}
          </AppText>
        </Pressable>
      );
    case "file":
      return <FileRow row={row} remote={remote} onPress={() => onPress(row)} />;
    case "clean":
      return (
        <Pressable
          accessibilityRole="button"
          onPress={() => onPress(row)}
          style={styles.row}
        >
          <AppText kind="footnote" tone="muted">
            {`${row.shown ? "Hide" : "Show"} ${row.count} clean ${row.count === 1 ? "submodule" : "submodules"}`}
          </AppText>
        </Pressable>
      );
  }
}, sameItem);

function sameItem(before: ItemProps, after: ItemProps): boolean {
  return (
    looksSame(before.row, after.row) &&
    before.remote === after.remote &&
    before.onPress === after.onPress &&
    before.onOpenGroup === after.onOpenGroup &&
    before.onRefresh === after.onRefresh
  );
}

/** Rows are made anew for each answer, and files and folders are many. */
function looksSame(before: ChangeRow, after: ChangeRow): boolean {
  if (before === after) return true;
  if (before.key !== after.key) return false;
  if (before.kind === "file" && after.kind === "file")
    return (
      before.file === after.file &&
      before.depth === after.depth &&
      before.ranges === after.ranges &&
      before.module.repoRoot === after.module.repoRoot
    );
  return (
    before.kind === "folder" &&
    after.kind === "folder" &&
    before.name === after.name &&
    before.depth === after.depth &&
    before.open === after.open
  );
}

function indent(depth: number) {
  return 16 + Math.min(depth, 10) * 16;
}

function Chevron({ open }: { open: boolean }) {
  const { colors } = useAppearance();
  return (
    <Symbol
      name={open ? "chevron.down" : "chevron.right"}
      size={11}
      weight="semibold"
      color={colors.muted}
    />
  );
}

const referenceText = {
  differs: "Differs from parent",
  conflicted: "Submodule reference conflict",
  unavailable: "Submodule details unavailable",
  dirty: null,
};

function ModuleHead({
  row: { module, open },
  onPress,
}: {
  row: Extract<ChangeRow, { kind: "module" }>;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const { parentReference } = module;
  const reference =
    parentReference === null ? null : referenceText[parentReference.status];
  const count = `${module.files.length} ${module.files.length === 1 ? "file" : "files"}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.module,
        { borderColor: colors.border },
        pressed && { backgroundColor: colors.selected },
      ]}
    >
      <Chevron open={open} />
      <View style={common.fill}>
        <AppText kind="headline" numberOfLines={1} ellipsizeMode="middle">
          {module.label}
        </AppText>
        <AppText kind="footnote" tone="muted" numberOfLines={1}>
          {[module.kind === "submodule" ? "Submodule" : null, module.headLabel]
            .filter(Boolean)
            .join(" · ")}
        </AppText>
        {reference !== null && (
          <AppText
            kind="footnote"
            tone={parentReference?.status === "differs" ? "muted" : "notice"}
          >
            {[reference, parentReference?.summary].filter(Boolean).join(" · ")}
          </AppText>
        )}
      </View>
      {(!open || module.files.length === 0) && (
        <AppText kind="footnote" tone="muted">
          {count}
        </AppText>
      )}
    </Pressable>
  );
}

function FileRow({
  row: { file, module, ranges, depth },
  remote,
  onPress,
}: {
  row: Extract<ChangeRow, { kind: "file" }>;
  remote: Live | null;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const look = buildGitFileRowMetadata(file);
  const { fileNameRanges, directoryRanges } = splitPathMatchRanges(
    file.path,
    look.fileName,
    look.directoryName,
    ranges,
  );
  const runningDir = module.repoRoot ?? "";
  const renamed =
    look.previousFileName !== null && look.previousFileName !== look.fileName;
  return (
    <ContextMenu
      items={[
        {
          title: "Open File",
          symbol: "doc.text",
          disabled: file.status === "deleted",
          onPress: () =>
            navigator.push({
              title: look.fileName,
              render: () => (
                <FileScreen
                  remote={remote}
                  workspacePath={runningDir}
                  filePath={file.path}
                  line={null}
                />
              ),
            }),
        },
        ...pathItems(runningDir, file.path),
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={describe(file, look.statusLabel, look.countTitle)}
        onPress={onPress}
        style={({ pressed }) => [
          styles.row,
          { paddingLeft: indent(depth ?? 0) },
          look.isConflict && [
            styles.conflict,
            { borderLeftColor: colors.danger },
          ],
          pressed && { backgroundColor: colors.selected },
        ]}
      >
        <FileIcon path={file.path} size={19} />
        <View style={common.fill}>
          <Marked
            kind="callout"
            tone="text"
            text={look.fileName}
            ranges={fileNameRanges}
          />
          {renamed && (
            <AppText kind="caption" tone="muted" numberOfLines={1}>
              {`from ${look.previousFileName}`}
            </AppText>
          )}
          {depth === null && look.directoryName !== "" && (
            <Marked
              kind="caption"
              tone="muted"
              text={look.directoryName}
              ranges={directoryRanges}
            />
          )}
        </View>
        {file.isBinary ? (
          <AppText kind="footnote" tone="muted">
            Binary
          </AppText>
        ) : (
          <Stats insertions={file.insertions} deletions={file.deletions} />
        )}
        <AppText
          kind="footnote"
          weight="600"
          tone={badgeTone[look.statusTone]}
          style={styles.letter}
        >
          {look.statusLetter}
        </AppText>
      </Pressable>
    </ContextMenu>
  );
}

function describe(file: GitChangedFile, status: string, counts: string) {
  return [file.path, status, file.isBinary ? "binary" : counts].join(", ");
}

/** Text with the letters a filter matched drawn in the accent colour. */
export function Marked({
  text,
  ranges,
  kind,
  tone,
}: {
  text: string;
  ranges: HighlightRanges;
  kind: "callout" | "caption";
  tone: "text" | "muted";
}) {
  const { colors } = useAppearance();
  const parts: { text: string; hit: boolean }[] = [];
  let from = 0;
  for (const [start, end] of ranges.toSorted((a, b) => a[0] - b[0])) {
    if (end < from) continue;
    if (start > from) parts.push({ text: text.slice(from, start), hit: false });
    parts.push({ text: text.slice(Math.max(start, from), end + 1), hit: true });
    from = end + 1;
  }
  if (from < text.length) parts.push({ text: text.slice(from), hit: false });
  return (
    <AppText
      kind={kind}
      tone={tone}
      numberOfLines={1}
      ellipsizeMode={kind === "caption" ? "head" : "middle"}
    >
      {parts.map((part, index) => (
        <Text
          key={index}
          style={part.hit && { color: colors.accent, fontWeight: "600" }}
        >
          {part.text}
        </Text>
      ))}
    </AppText>
  );
}

const styles = StyleSheet.create({
  search: { marginHorizontal: 16, marginVertical: 10 },
  list: { paddingBottom: 40 },
  notice: { paddingHorizontal: 16, paddingTop: 10 },
  watcher: { alignItems: "flex-start", paddingHorizontal: 16, paddingTop: 10 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 40,
    paddingHorizontal: 16,
  },
  none: { paddingHorizontal: 16, paddingVertical: 12 },
  module: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  section: { flexDirection: "row", alignItems: "center", paddingRight: 6 },
  sectionPress: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingLeft: 16,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingRight: 16,
    paddingVertical: 4,
  },
  conflict: { borderLeftWidth: 3 },
  letter: { width: 16, textAlign: "center" },
});
