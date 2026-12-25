import { gitChangedFileBelongsToBundleGroup } from "@/lib/git/panel-file-rendering";
import { statusBadgeStyle, type StatusBadgeStyle } from "@/lib/git/status-icon";
import { resolveAbsolutePath } from "@/lib/path/cross-platform-path";
import {
  projectWorkspaceFileList,
  selectWatchableDirectoryPaths,
  WORKSPACE_FILE_LIST_ROOT_PATH,
} from "@/lib/workspace/workspace-file-list-tree";
import { projectWorkspaceSearchPaths } from "@/lib/workspace/workspace-path-search-projection";
import {
  useFileTreeExpandedPaths,
  useFileTreeStore,
  useSelectedFileTreeWorkspace,
} from "@/stores/file-tree/file-tree-store";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import type { Task } from "../../../client";
import { common, useAppearance } from "../../appearance";
import { request } from "../../create/creation";
import {
  AppText,
  ContextMenu,
  EmptyState,
  SearchField,
  SkeletonRows,
  Symbol,
  type Tone,
} from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { noCounts } from "../diff/folder-counts";
import type { Live } from "../read";
import {
  noFiles,
  openFileList,
  type FileList,
  type FileListConnection,
} from "./file-list";
import { FileIcon } from "./FileIcon";
import { FileScreen } from "./FileScreen";
import {
  noStatus,
  openGitStatus,
  type GitSnapshot,
  type GitStatus,
  type GitStatusConnection,
} from "./git-status";
import { useConnection } from "./live";
import { RootButton } from "./RootPicker";
import { pickRoot, rootUsable, type Root } from "./roots";
import { fileTree, foldersHolding, treeRows, type TreeRow } from "./rows";
import { sampleStatus, sampleTree } from "./sample";
import { copyText } from "./share";
import { useRoots } from "./useRoots";

const SEARCH_DELAY_MS = 200;
const SAMPLE_HOST = "sample";
export const badgeTone: Record<StatusBadgeStyle["tone"], Tone> = {
  success: "success",
  destructive: "error",
  muted: "muted",
  primary: "accent",
  warning: "notice",
};

export function useDelayed<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

export function Files({ remote, task }: { remote: Live | null; task: Task }) {
  const hostId = remote?.hostId ?? SAMPLE_HOST;
  const saved = useSelectedFileTreeWorkspace(task.id, hostId);
  const select = useFileTreeStore((state) => state.setSelectedWorkspace);
  const { roots, reload } = useRoots(remote, task, "directory", saved);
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
  const root = pickRoot(roots.data, saved, noCounts.get());
  if (!root)
    return (
      <EmptyState
        symbol="folder"
        title={
          roots.data.some((item) => item.state === "checking")
            ? "Checking folders…"
            : roots.data.length
              ? "Folders unavailable"
              : "No folders on this computer"
        }
        detail={
          roots.data.length
            ? "They may have been moved or deleted."
            : "This task has no folder here."
        }
        action={{ label: "Retry", onPress: reload }}
      />
    );
  return (
    <>
      {(roots.data.length > 1 || !rootUsable(root)) && (
        <RootButton
          roots={roots.data}
          root={root}
          counts={noCounts}
          onSelect={(next) => select(task.id, hostId, next.path)}
        />
      )}
      <Tree
        key={root.path}
        remote={remote}
        hostId={hostId}
        task={task}
        root={root}
      />
    </>
  );
}

interface Search {
  query: string;
  paths: readonly string[];
  truncated: boolean;
}

/** Null while the computer has not answered, and where it cannot search. */
function useComputerSearch(
  remote: Live | null,
  task: Task,
  root: Root,
  query: string,
): Search | null {
  const [found, setFound] = useState<Search | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  useEffect(() => {
    if (!remote || !query || unsupported) return;
    const lifetime = new AbortController();
    const source = { ...remote, signal: lifetime.signal };
    void request(source, "workspace.searchPaths", {
      epicId: task.id,
      reference: { root: root.path },
      query,
      limit: 50,
      kinds: "both",
    }).then(
      (answer) => {
        if (lifetime.signal.aborted) return;
        setFound(
          answer.outcome === "ready"
            ? {
                query,
                paths: projectWorkspaceSearchPaths(answer.results).paths,
                truncated: answer.truncated,
              }
            : null,
        );
      },
      (error: unknown) => {
        if (lifetime.signal.aborted) return;
        setFound(null);
        if (cannotServe(error)) setUnsupported(true);
      },
    );
    return () => lifetime.abort();
  }, [remote, task.id, root.path, query, unsupported]);
  return query && remote && !unsupported ? found : null;
}

function cannotServe(error: unknown) {
  return (
    error instanceof Error &&
    (("code" in error && error.code === "E_HOST_UNSUPPORTED") ||
      error.message.includes("No resolver registered"))
  );
}

function statusByPath(snapshot: GitSnapshot | null) {
  const badges = new Map<string, StatusBadgeStyle>();
  for (const file of snapshot?.files ?? [])
    if (
      !badges.has(file.path) ||
      gitChangedFileBelongsToBundleGroup(file, "changes")
    )
      badges.set(file.path, statusBadgeStyle(file.status));
  return badges;
}

function Tree({
  remote,
  hostId,
  task,
  root,
}: {
  remote: Live | null;
  hostId: string;
  task: Task;
  root: Root;
}) {
  const navigator = useNavigator();
  const [query, setQuery] = useState("");
  const needle = useDelayed(query.trim(), SEARCH_DELAY_MS);
  const expandedPaths = useFileTreeExpandedPaths(task.id, hostId, root.path);
  const setExpanded = useFileTreeStore((state) => state.setExpandedPaths);
  const prune = useFileTreeStore((state) => state.pruneExpandedPaths);

  const files = useConnection<FileList, FileListConnection>({
    remote,
    subject: root.path,
    initial: noFiles,
    open: (source, emit) =>
      openFileList(source, root.path, emit, (gone) =>
        prune(task.id, hostId, root.path, gone),
      ),
  });
  const git = useConnection<GitStatus, GitStatusConnection>({
    remote,
    subject: root.isGitRepo ? root.path : null,
    initial: noStatus,
    open: (source, emit) => openGitStatus(source, root.path, emit),
  });
  const watched = useMemo(
    () => selectWatchableDirectoryPaths(expandedPaths),
    [expandedPaths],
  );
  const connection = files.connection;
  useEffect(() => connection?.watch(watched), [connection, watched]);

  const sample = remote ? null : sampleTree(root.path);
  const listings = sample === null ? files.value.listings : sample.listings;
  const failure = sample === null ? files.value.error : sample.error;
  const listing = useMemo(
    () =>
      projectWorkspaceFileList(
        listings,
        new Set([WORKSPACE_FILE_LIST_ROOT_PATH, ...watched]),
      ),
    [listings, watched],
  );
  const search = useComputerSearch(remote, task, root, needle);
  const expanded = useMemo(() => new Set(expandedPaths), [expandedPaths]);
  const { paths } = listing;
  const tree = useMemo(() => fileTree(paths), [paths]);
  const rows = useMemo(() => {
    if (!needle) return treeRows(tree, expanded, false);
    const lower = needle.toLowerCase();
    const found =
      search?.paths ??
      paths.filter((path) =>
        path
          .replace(/\/$/, "")
          .split("/")
          .at(-1)
          ?.toLowerCase()
          .includes(lower),
      );
    return treeRows(fileTree(found), "all", false);
  }, [needle, search, paths, tree, expanded]);
  const snapshot = remote ? git.value.snapshot : sampleStatus;
  const badges = useMemo(() => statusByPath(snapshot), [snapshot]);
  const changedFolders = useMemo(() => foldersHolding(badges.keys()), [badges]);
  const ignored = useMemo(() => new Set(listing.ignoredPaths), [listing]);

  function isIgnored(path: string) {
    if (ignored.size === 0) return false;
    if (ignored.has(path)) return true;
    let slash = path.indexOf("/");
    while (slash !== -1) {
      if (ignored.has(path.slice(0, slash + 1))) return true;
      slash = path.indexOf("/", slash + 1);
    }
    return false;
  }
  const latest = useRef({ needle, expandedPaths });
  useEffect(() => {
    latest.current = { needle, expandedPaths };
  }, [needle, expandedPaths]);
  const press = useCallback(
    (row: TreeRow) => {
      if (!row.folder) {
        navigator.push({
          title: row.name,
          render: () => (
            <FileScreen
              remote={remote}
              workspacePath={root.path}
              filePath={row.path}
              line={null}
            />
          ),
        });
        return;
      }
      const { needle: filter, expandedPaths: open } = latest.current;
      if (filter) return;
      setExpanded(
        task.id,
        hostId,
        root.path,
        open.includes(row.path)
          ? open.filter((path) => path !== row.path)
          : [...open, row.path],
      );
    },
    [navigator, remote, root.path, setExpanded, task.id, hostId],
  );
  const drawn = useMemo(
    () => [expanded, badges, changedFolders, ignored, needle],
    [expanded, badges, changedFolders, ignored, needle],
  );

  const notice = needle
    ? search?.truncated
      ? `Showing the first ${search.paths.length} matches. Narrow the filter to see more.`
      : null
    : listing.truncated
      ? "Some folders hold more files than can be shown."
      : null;
  const ready = sample === null ? files.value.ready : sample.error === null;
  return (
    <>
      <SearchField
        value={query}
        onChange={setQuery}
        placeholder="Filter files by name…"
        style={styles.search}
      />
      {failure !== null && ready && (
        <AppText kind="footnote" tone="error" style={styles.notice}>
          {failure}
        </AppText>
      )}
      {!ready && failure === null ? (
        <SkeletonRows count={10} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(row) => row.path}
          extraData={drawn}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentInsetAdjustmentBehavior="automatic"
          initialNumToRender={20}
          windowSize={9}
          ListHeaderComponent={
            notice ? (
              <AppText kind="footnote" tone="muted" style={styles.notice}>
                {notice}
              </AppText>
            ) : undefined
          }
          ListEmptyComponent={
            !ready ? (
              <EmptyState
                symbol="exclamationmark.triangle"
                title="Unable to load files."
                detail={failure ?? undefined}
                action={{ label: "Retry", onPress: files.reconnect }}
              />
            ) : needle ? (
              <EmptyState
                symbol="magnifyingglass"
                title="No files match the filter."
              />
            ) : (
              <EmptyState symbol="folder" title="This folder is empty." />
            )
          }
          renderItem={({ item }) => (
            <FileRow
              row={item}
              open={needle ? true : expanded.has(item.path)}
              badge={badges.get(item.path) ?? null}
              changed={item.folder && changedFolders.has(item.path)}
              ignored={isIgnored(item.path)}
              workspacePath={root.path}
              onPress={press}
            />
          )}
        />
      )}
    </>
  );
}

const FileRow = memo(
  function FileRow({
    row,
    open,
    badge,
    changed,
    ignored,
    workspacePath,
    onPress,
  }: {
    row: TreeRow;
    open: boolean;
    badge: StatusBadgeStyle | null;
    changed: boolean;
    ignored: boolean;
    workspacePath: string;
    onPress: (row: TreeRow) => void;
  }) {
    const { colors } = useAppearance();
    const relative = row.path.replace(/\/$/, "");
    return (
      <ContextMenu
        items={[
          {
            title: "Copy Path",
            symbol: "doc.on.doc",
            onPress: () =>
              void copyText(
                resolveAbsolutePath(workspacePath, relative),
                "Copied path",
              ),
          },
          {
            title: "Copy Relative Path",
            symbol: "doc.on.doc",
            onPress: () => void copyText(relative, "Copied relative path"),
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[
            row.name,
            row.folder ? "folder" : null,
            badge?.label,
            ignored ? "ignored" : null,
          ]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={row.folder ? { expanded: open } : undefined}
          onPress={() => onPress(row)}
          style={({ pressed }) => [
            styles.row,
            { paddingLeft: 12 + Math.min(row.depth, 12) * 16 },
            pressed && { backgroundColor: colors.selected },
          ]}
        >
          <View style={styles.disclosure}>
            {row.folder && (
              <Symbol
                name={open ? "chevron.down" : "chevron.right"}
                size={11}
                weight="semibold"
                color={colors.muted}
              />
            )}
          </View>
          <View style={ignored && styles.ignored}>
            {row.folder ? (
              <Symbol name="folder.fill" size={17} color={colors.muted} />
            ) : (
              <FileIcon path={row.path} size={19} />
            )}
          </View>
          <AppText
            kind="callout"
            numberOfLines={1}
            ellipsizeMode="middle"
            style={[common.fill, ignored && styles.ignored]}
          >
            {row.name}
          </AppText>
          {badge && (
            <AppText kind="footnote" weight="600" tone={badgeTone[badge.tone]}>
              {badge.letter}
            </AppText>
          )}
          {changed && (
            <View
              style={[styles.changed, { backgroundColor: colors.notice }]}
            />
          )}
        </Pressable>
      </ContextMenu>
    );
  },
  (before, after) =>
    before.row.path === after.row.path &&
    before.row.depth === after.row.depth &&
    before.open === after.open &&
    before.badge?.letter === after.badge?.letter &&
    before.changed === after.changed &&
    before.ignored === after.ignored &&
    before.onPress === after.onPress,
);

const styles = StyleSheet.create({
  search: { marginHorizontal: 16, marginVertical: 10 },
  notice: { paddingHorizontal: 16, paddingVertical: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingRight: 16,
    gap: 8,
  },
  disclosure: { width: 16, alignItems: "center" },
  ignored: { opacity: 0.45 },
  changed: { width: 7, height: 7, borderRadius: 4 },
});
