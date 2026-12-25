import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import { useCallback, useMemo, useState } from "react";
import { FlatList } from "react-native";
import {
  createWorktreeBranchSearchIndex,
  filterWorktreeBranchRows,
  pathSearchBasename,
  pathSearchTail,
} from "@/components/home/data/worktree-branch-search";
import { worktreeImportRows } from "@/components/home/worktree/worktree-unified-picker-model";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import { EmptyState, haptic, Row } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { hostWorktrees, useHostRead } from "../read";
import { useLentFolders } from "./folders";

const ALL = {
  includeActivity: false,
  activityPaths: null,
  cursor: null,
  limit: null,
  forceRefresh: false,
} as const;

interface Line {
  readonly id: string;
  readonly searchBranch: string;
  readonly searchPathTail: string;
  readonly searchPathBasename: string;
  readonly searchFullPath: string;
  readonly locked: boolean;
  readonly selected: boolean;
  readonly intent: WorktreeFolderIntent;
}

/** The worktrees a folder already has on this computer. */
export function WorktreesScreen({ path }: { path: string }) {
  const navigator = useNavigator();
  const folders = useLentFolders();
  const row = folders?.rows.find((item) => item.path === path) ?? null;
  const read = useHostRead(hostWorktrees, folders?.remote ?? null, ALL);
  const uncommitted = useMemo(
    () =>
      new Map(
        (read.data?.worktrees ?? []).map((item) => [
          item.worktreePath,
          item.uncommittedCount,
        ]),
      ),
    [read.data],
  );
  const [query, setQuery] = useState("");
  const lines = useMemo<readonly Line[]>(() => {
    if (row === null || row.summary === null) return [];
    const all = worktreeImportRows({
      workspacePath: row.path,
      repoIdentifier: row.repo,
      isPrimary: row.primary,
      summary: row.summary,
      currentIntent: row.intent,
    }).map((item) => ({
      id: item.id,
      searchBranch: item.branch ?? workspaceFolderName(item.worktreePath),
      searchPathTail: pathSearchTail(item.worktreePath),
      searchPathBasename: pathSearchBasename(item.worktreePath),
      searchFullPath: item.worktreePath,
      locked: item.isLocked,
      selected: item.selected,
      intent: item.intent,
    }));
    return [
      ...all.filter((item) => item.selected),
      ...all.filter((item) => !item.selected),
    ];
  }, [row]);
  const index = useMemo(() => createWorktreeBranchSearchIndex(lines), [lines]);
  const shown = useMemo(
    () => filterWorktreeBranchRows(lines, index, query),
    [lines, index, query],
  );
  useBar({
    title: "Existing worktree",
    search:
      lines.length > 5
        ? { placeholder: "Search worktrees", onChange: setQuery }
        : undefined,
  });
  const renderItem = useCallback(
    ({ item }: { item: Line }) => {
      const count = uncommitted.get(item.searchFullPath) ?? 0;
      return (
        <Row
          title={item.searchBranch}
          subtitle={
            count > 0
              ? `${item.searchFullPath}\n${count} uncommitted`
              : item.searchFullPath
          }
          symbol={item.locked ? "lock" : "folder"}
          trailing={item.selected ? "check" : undefined}
          onPress={() => {
            haptic("selection");
            folders?.stage(item.intent);
            navigator.back();
          }}
        />
      );
    },
    [folders, navigator, uncommitted],
  );
  return (
    <FlatList
      data={shown}
      keyExtractor={(item) => item.id}
      renderItem={renderItem}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListEmptyComponent={
        <EmptyState
          symbol="folder"
          title={
            lines.length === 0
              ? "No existing worktrees"
              : "No matching worktrees"
          }
        />
      }
    />
  );
}
