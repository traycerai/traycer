import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, TextInput, View } from "react-native";
import {
  createWorktreeBranchSearchIndex,
  filterWorktreeBranchRows,
  pathSearchBasename,
  pathSearchTail,
} from "@/components/home/data/worktree-branch-search";
import {
  buildUnifiedPickerModel,
  newWorktreeIntent,
  type UnifiedPickerSourceOption,
} from "@/components/home/worktree/worktree-unified-picker-model";
import { createWorktreeRetryIdentity } from "@/lib/worktree/worktree-retry-identity";
import { useAppearance } from "../../appearance";
import { AppText, EmptyState, haptic, Row, SkeletonRows } from "../../parts";
import { useBar } from "../../shell/bar";
import { branchLists, useHostRead } from "../read";
import { useLentFolders, type FolderRow, type Folders } from "./folders";

const SAVE_AFTER_MS = 500;

interface SourceRow {
  readonly id: string;
  readonly searchBranch: string;
  readonly searchPathTail: string;
  readonly searchPathBasename: string;
  readonly searchFullPath: string;
  readonly option: UnifiedPickerSourceOption;
}

/** Where a new worktree starts from, and what its branch is called. */
export function BranchScreen({ path }: { path: string }) {
  const folders = useLentFolders();
  const row = folders?.rows.find((item) => item.path === path);
  if (!folders || !row || row.summary === null || row.location !== "worktree")
    return null;
  return <BranchForm key={path} folders={folders} row={row} />;
}

function BranchForm({ folders, row }: { folders: Folders; row: FolderRow }) {
  const { colors } = useAppearance();
  const { path, summary, intent, newBranch } = row;
  const read = useHostRead(branchLists, folders.remote, {
    workspacePath: path,
    includeRemote: true,
  });
  const uncommitted = read.data?.uncommittedFileCount ?? 0;
  const model = useMemo(
    () =>
      summary === null
        ? null
        : buildUnifiedPickerModel({
            summary,
            branches: read.data?.branches ?? [],
            currentIntent: intent,
            defaultNewBranchName: newBranch,
            uncommittedFileCount: uncommitted,
          }),
    [summary, read.data, intent, newBranch, uncommitted],
  );
  const chosen = model?.newBranchSourceId ?? null;
  const branch = intent?.kind === "worktree" ? intent.branch : null;
  const staged = branch?.type === "new" ? branch.name : null;

  // What is typed and not staged yet. Null while the field shows the staged name.
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? staged ?? newBranch;
  const [query, setQuery] = useState("");
  // The branch in use leads the list it opened with, and does not jump when
  // another one is picked.
  const [lead] = useState(chosen);
  useBar({
    title: "Branch",
    search: { placeholder: "Search branches", onChange: setQuery },
  });

  const rows = useMemo(() => {
    const all = (model?.sourceOptions ?? []).map<SourceRow>((option) => ({
      id: option.id,
      searchBranch: option.name,
      searchPathTail: pathSearchTail(option.name),
      searchPathBasename: pathSearchBasename(option.name),
      searchFullPath: option.name,
      option,
    }));
    const first = all.findIndex((item) => item.id === lead);
    return first <= 0
      ? all
      : [all[first], ...all.slice(0, first), ...all.slice(first + 1)];
  }, [model, lead]);
  const index = useMemo(() => createWorktreeBranchSearchIndex(rows), [rows]);
  const shown = useMemo(
    () => filterWorktreeBranchRows(rows, index, query),
    [rows, index, query],
  );

  const source =
    model?.sourceOptions.find((option) => option.id === chosen) ?? null;
  const save = (typedName: string) => {
    const branchName = typedName.trim();
    if (source === null || branchName.length === 0) return;
    folders.stage(
      newWorktreeIntent({
        workspacePath: path,
        repoIdentifier: row.repo,
        isPrimary: row.primary,
        source,
        branchName,
        collision: "fail",
      }),
    );
    setTyped(null);
  };
  const latest = useRef({ typed, save });
  useEffect(() => {
    latest.current = { typed, save };
  });
  useEffect(() => {
    if (typed === null) return;
    const timer = setTimeout(() => latest.current.save(typed), SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const flush = useCallback(() => {
    if (latest.current.typed !== null)
      latest.current.save(latest.current.typed);
  }, []);
  useEffect(() => flush, [flush]);

  const pick = useCallback(
    (option: UnifiedPickerSourceOption) => {
      haptic("selection");
      const own = ownName(branch, latest.current.typed);
      setTyped(null);
      folders.stage(
        newWorktreeIntent(
          own === null
            ? {
                workspacePath: path,
                repoIdentifier: row.repo,
                isPrimary: row.primary,
                source: option,
                branchName: option.defaultNewBranchName,
                collision: "random",
                retryIdentity: createWorktreeRetryIdentity(),
              }
            : {
                workspacePath: path,
                repoIdentifier: row.repo,
                isPrimary: row.primary,
                source: option,
                branchName: own,
                collision: "fail",
              },
        ),
      );
    },
    [branch, folders, path, row.repo, row.primary],
  );
  const renderItem = useCallback(
    ({ item }: { item: SourceRow }) => (
      <SourceLine
        option={item.option}
        selected={item.id === chosen}
        uncommitted={uncommitted}
        onPick={pick}
      />
    ),
    [chosen, uncommitted, pick],
  );

  return (
    <FlatList
      data={shown}
      keyExtractor={(item) => item.id}
      renderItem={renderItem}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentInsetAdjustmentBehavior="automatic"
      ListHeaderComponent={
        <View style={styles.head}>
          <AppText kind="footnote" tone="muted" style={styles.label}>
            New branch name
          </AppText>
          <TextInput
            accessibilityLabel="New branch name"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            clearButtonMode="while-editing"
            editable={source !== null}
            placeholder="New branch name (required)"
            placeholderTextColor={colors.muted}
            returnKeyType="done"
            value={name}
            onChangeText={setTyped}
            onBlur={flush}
            style={[
              styles.name,
              { color: colors.text, backgroundColor: colors.row },
            ]}
          />
          {typed !== null && typed.trim().length === 0 && (
            <AppText kind="footnote" tone="error" style={styles.label}>
              Branch name required
            </AppText>
          )}
          <AppText
            kind="footnote"
            tone="muted"
            accessibilityRole="header"
            style={[styles.label, styles.from]}
          >
            Source
          </AppText>
        </View>
      }
      ListEmptyComponent={
        read.data === null && read.error === null ? (
          <SkeletonRows count={6} />
        ) : (
          <EmptyState
            symbol="arrow.triangle.branch"
            title={
              read.error === null
                ? query.trim()
                  ? "No matching branches"
                  : "No branches available"
                : "Couldn't load branches."
            }
            action={
              read.error === null
                ? undefined
                : {
                    label: "Try again",
                    onPress: () => void read.refresh(),
                    busy: read.loading,
                  }
            }
          />
        )
      }
    />
  );
}

/** The name the person gave the branch, or null while it is a generated one. */
function ownName(
  branch: Extract<WorktreeFolderIntent, { kind: "worktree" }>["branch"] | null,
  typed: string | null,
): string | null {
  if (typed !== null && typed.trim().length > 0) return typed.trim();
  return branch?.type === "new" && branch.collision !== "random"
    ? branch.name
    : null;
}

const SourceLine = memo(function SourceLine({
  option,
  selected,
  uncommitted,
  onPick,
}: {
  option: UnifiedPickerSourceOption;
  selected: boolean;
  uncommitted: number;
  onPick: (option: UnifiedPickerSourceOption) => void;
}) {
  return (
    <Row
      title={option.carryUncommittedChanges ? option.label : option.name}
      subtitle={
        option.carryUncommittedChanges
          ? `${uncommitted} uncommitted`
          : option.isRemote
            ? "remote"
            : undefined
      }
      symbol={
        option.carryUncommittedChanges
          ? "pencil.and.list.clipboard"
          : "arrow.triangle.branch"
      }
      trailing={selected ? "check" : undefined}
      onPress={() => onPick(option)}
    />
  );
});

const styles = StyleSheet.create({
  head: { paddingHorizontal: 16, paddingTop: 12 },
  label: { paddingHorizontal: 16, paddingVertical: 6 },
  from: { paddingTop: 18 },
  name: {
    minHeight: 50,
    borderRadius: 24,
    borderCurve: "continuous",
    paddingHorizontal: 16,
    fontSize: 17,
  },
});
