/**
 * Opener "Diff" sub-page (two-step): step 1 picks a linked git workspace, step
 * 2 fuzzes that workspace's changed files. A single git-workspace epic skips
 * straight to the changed-file step. The chosen file opens into the target
 * group as a GitDiffTileRef. Non-git workspaces are excluded (no changes to
 * diff). Snapshot diffs stay programmatic (out of scope).
 *
 * Large-list handling mirrors the Files sub-page: substring-filter by the live
 * palette query, render the top `OPENER_RESULT_CAP` rows, append a hint when
 * capped.
 */
import { useMemo } from "react";
import { getBasename } from "@/lib/path/cross-platform-path";
import type {
  GitChangedFile,
  WorktreeBindingSelectorRow,
} from "@traycer/protocol/host";
import { useGitListChangedFilesSubscription } from "@/hooks/git/use-git-list-changed-files-subscription";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useWorktreeListBindingsForEpicForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import { useActiveEpicHostId } from "@/lib/commands/sources/open/use-active-epic-projection";
import { isGitSelectable } from "@/lib/worktree/worktree-git-selectable";
import { makeGitFileDiffTileForFile } from "@/lib/git/git-diff-tile";
import { openTileIntoTargetGroup } from "@/lib/commands/actions";
import { usePaletteLiveQuery } from "@/lib/commands/palette-query-context";
import { matchesPathQuery } from "@/lib/commands/path-query";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  OPENER_RESULT_CAP,
  openerActionLeaf,
  openerSubpageLeaf,
  openerTruncatedHint,
} from "@/lib/commands/sources/open/open-leaf";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
} from "@/lib/commands/types";
import {
  buildRankedPathItems,
  openerPathTreeId,
} from "@/lib/commands/sources/open/path-tree-items";

interface ChangedFileLeavesArgs {
  readonly ctx: CommandContext;
  readonly hostId: string;
  readonly workspacePath: string;
  readonly files: ReadonlyArray<GitChangedFile>;
  readonly query: string;
}

function changedFileLeaves(
  args: ChangedFileLeavesArgs,
): ReadonlyArray<CommandItem> {
  const { ctx, hostId, workspacePath, files, query } = args;
  const matched = files.filter((file) => matchesPathQuery(query, file.path));
  const shown = matched.slice(0, OPENER_RESULT_CAP);
  const leaves = shown.map((file) => ({
    path: file.path,
    displaySegments: null,
    structuralSegments: null,
    gitStatus: file.status,
    item: {
      ...openerActionLeaf({
        id: `open:diff:${workspacePath}:${file.path}:${file.stage}`,
        // Workspace-relative path (not just the basename) so duplicate filenames
        // are distinguishable; the row dims the directory, emphasizes the name.
        label: file.path,
        keywords: [file.path],
        run: () =>
          openTileIntoTargetGroup({
            tabId: ctx.activeTabId,
            groupId: ctx.targetGroupId,
            ref: makeGitFileDiffTileForFile({
              hostId,
              runningDir: workspacePath,
              file,
              repositoryContext: null,
            }),
            dedupe: false,
            navigateNestedFocus: ctx.router.navigateNestedFocus,
          }),
      }),
      hint: file.isBinary
        ? undefined
        : `+${file.insertions} \u2212${file.deletions}`,
    },
  }));
  const treeId = openerPathTreeId("diff", hostId, workspacePath);
  // One flat list: changed files are few, and folders only stand in their way.
  const items = buildRankedPathItems(treeId, leaves);
  if (matched.length > shown.length) {
    return [...items, openerTruncatedHint("diff", shown.length)];
  }
  return items;
}

function useDiffStepItems(
  ctx: CommandContext,
  row: WorktreeBindingSelectorRow | null,
): ReadonlyArray<CommandItem> {
  const ignoreWhitespace = useSettingsStore(
    (s) => s.diffViewerPreferences.ignoreWhitespace,
  );
  const runningDir = row === null ? null : row.runningDir;
  const changed = useGitListChangedFilesSubscription({
    hostId: row === null ? "" : row.hostId,
    runningDir,
    ignoreWhitespace,
    enabled: row !== null,
  });
  const query = usePaletteLiveQuery();
  const files = changed.data?.files;
  return useMemo<ReadonlyArray<CommandItem>>(() => {
    if (row === null || files === undefined) return [];
    return changedFileLeaves({
      ctx,
      hostId: row.hostId,
      workspacePath: row.runningDir,
      files,
      query,
    });
  }, [ctx, row, files, query]);
}

function makeDiffStepSubpage(row: WorktreeBindingSelectorRow): CommandSubpage {
  return {
    id: `open:diff:ws:${row.hostId}:${encodeURIComponent(row.runningDir)}`,
    title: getBasename(row.runningDir),
    useItems: (ctx) => useDiffStepItems(ctx, row),
  };
}

export function useDiffOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  // The epic's worktree bindings are host-local records of the host serving
  // the epic - read them there (`useActiveEpicHostId`), not from whichever
  // host the app points at.
  const activeEpicHostId = useActiveEpicHostId(ctx.activeEpicId);
  const bindingsQuery = useWorktreeListBindingsForEpicForClient({
    client: useHostClientForHostId(activeEpicHostId),
    epicId: ctx.activeEpicId ?? "",
    enabled: ctx.activeEpicId !== null,
  });
  const gitWorkspaces = useMemo(
    () => bindingsQuery.data?.rows.filter((row) => isGitSelectable(row)) ?? [],
    [bindingsQuery.data?.rows],
  );
  // Single git-workspace epics skip the workspace step. The changed-files
  // subscription is called unconditionally (null/disabled when not single).
  const singleRow = gitWorkspaces.length === 1 ? gitWorkspaces[0] : null;
  const singleStep = useDiffStepItems(ctx, singleRow);
  return useMemo<ReadonlyArray<CommandItem>>(() => {
    if (singleRow !== null) return singleStep;
    return gitWorkspaces.map((row) =>
      openerSubpageLeaf({
        id: `open:diff:ws:${row.hostId}:${encodeURIComponent(row.runningDir)}`,
        label: getBasename(row.runningDir),
        keywords: [row.runningDir],
        subpage: makeDiffStepSubpage(row),
      }),
    );
  }, [gitWorkspaces, singleRow, singleStep]);
}
