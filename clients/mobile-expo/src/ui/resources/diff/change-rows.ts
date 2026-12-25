import {
  createGitChangedFileSearchIndex,
  filterGitChangedFiles,
} from "@/lib/git/git-changed-file-search";
import type {
  GitModuleGroup,
  GitModuleGroupsModel,
} from "@/lib/git/git-repo-tree";
import {
  buildGitPanelFileSections,
  sortGitPanelFlatFiles,
} from "@/lib/git/panel-file-rendering";
import type { HighlightRanges } from "@/lib/git/path-highlight";
import type { GitDiffBundleGroup } from "@/stores/epics/canvas/types";
import type {
  GitChangedFile,
  RepoState,
} from "@traycer/protocol/host/git-schemas";
import { fileTree, treeRows } from "../files/rows";

export type ChangeRow = { readonly key: string } & (
  | { kind: "module"; module: GitModuleGroup; open: boolean }
  | { kind: "banner"; text: string; slow: boolean }
  | { kind: "empty"; unavailable: boolean }
  | {
      kind: "section";
      module: GitModuleGroup;
      group: GitDiffBundleGroup;
      files: readonly GitChangedFile[];
      open: boolean;
    }
  | { kind: "folder"; name: string; depth: number; open: boolean }
  | {
      kind: "file";
      module: GitModuleGroup;
      file: GitChangedFile;
      ranges: HighlightRanges;
      /** Null in a plain list, where the folder is part of the row. */
      depth: number | null;
    }
  | { kind: "clean"; count: number; shown: boolean }
);

export interface ChangeView {
  readonly query: string;
  readonly tree: boolean;
  readonly showClean: boolean;
  /** What the person opened or closed, by row key. */
  readonly toggled: ReadonlyMap<string, boolean>;
}

const noMatches = new Map<string, HighlightRanges>();
const NO_RANGES: HighlightRanges = [];

function short(sha: string | null) {
  return sha === null ? "?" : sha.slice(0, 7);
}
export function repoStateText(
  state: Exclude<RepoState, { kind: "clean" }>,
  conflicts: number,
): string {
  switch (state.kind) {
    case "merge":
      return `Merge in progress - ${conflicts} conflicts`;
    case "rebase":
      return `Rebase in progress - step ${state.step ?? "?"}/${state.totalSteps ?? "?"} onto ${short(state.ontoSha)}`;
    case "cherry-pick":
      return `Cherry-pick in progress - picking ${short(state.pickingSha)}`;
    case "revert":
      return `Revert in progress - reverting ${short(state.revertingSha)}`;
    case "am":
      return state.patchName
        ? `git am in progress - ${state.patchName}`
        : "git am in progress";
    case "bisect":
      return "Bisect in progress";
  }
}

/** The one repository of a folder without submodules, which needs no heading. */
export function onlyModule(model: GitModuleGroupsModel) {
  const [module] = model.modules;
  return model.hiddenCleanModuleCount === 0 &&
    model.modules.length === 1 &&
    module.kind === "root"
    ? module
    : null;
}

function matchFiles(files: readonly GitChangedFile[], query: string) {
  if (!query) return { files, ranges: noMatches };
  const found = filterGitChangedFiles(
    files,
    createGitChangedFileSearchIndex(files),
    query,
  );
  return {
    files: found.map((match) => match.file),
    ranges: new Map(
      found.map((match) => [
        `${match.file.stage}:${match.file.path}`,
        match.pathRanges,
      ]),
    ),
  };
}

function moduleRows(
  module: GitModuleGroup,
  query: string,
  view: ChangeView,
): ChangeRow[] {
  const rows: ChangeRow[] = [];
  if (module.repoState !== null && module.repoState.kind !== "clean")
    rows.push({
      key: `${module.key}:state`,
      kind: "banner",
      text: repoStateText(
        module.repoState,
        module.files.filter((file) => file.stage === "conflicted").length,
      ),
      slow: module.repoMode === "degraded",
    });
  if (
    module.unavailable ||
    module.repoRoot === null ||
    module.files.length === 0
  ) {
    rows.push({
      key: `${module.key}:empty`,
      kind: "empty",
      unavailable: module.unavailable,
    });
    return rows;
  }
  const found = matchFiles(module.files, query);
  for (const section of buildGitPanelFileSections(module.files, found.files)) {
    const { group, visibleFiles } = section;
    if (visibleFiles.length === 0) continue;
    const key = `${module.key}:${group}`;
    // A search opens everything it finds something in.
    const open = query !== "" || (view.toggled.get(key) ?? true);
    rows.push({
      key,
      kind: "section",
      module,
      group,
      files: visibleFiles,
      open,
    });
    if (!open) continue;
    const fileRow = (
      file: GitChangedFile,
      depth: number | null,
    ): ChangeRow => ({
      key: `${key}:${file.stage}:${file.path}`,
      kind: "file",
      module,
      file,
      ranges: found.ranges.get(`${file.stage}:${file.path}`) ?? NO_RANGES,
      depth,
    });
    if (!view.tree) {
      for (const file of sortGitPanelFlatFiles(visibleFiles))
        rows.push(fileRow(file, null));
      continue;
    }
    const byPath = new Map<string, GitChangedFile[]>();
    for (const file of visibleFiles) {
      const same = byPath.get(file.path);
      if (same) same.push(file);
      else byPath.set(file.path, [file]);
    }
    let closedDepth = Infinity;
    for (const row of treeRows(fileTree(byPath.keys()), "all", true)) {
      if (row.depth > closedDepth) continue;
      closedDepth = Infinity;
      if (!row.folder) {
        for (const file of byPath.get(row.path) ?? [])
          rows.push(fileRow(file, row.depth));
        continue;
      }
      const folder = `${key}/${row.path}`;
      const folderOpen = query !== "" || (view.toggled.get(folder) ?? true);
      if (!folderOpen) closedDepth = row.depth;
      rows.push({
        key: folder,
        kind: "folder",
        name: row.name,
        depth: row.depth,
        open: folderOpen,
      });
    }
  }
  return rows;
}

/** Empty only when a search finds nothing. */
export function changeRows(
  model: GitModuleGroupsModel,
  view: ChangeView,
): readonly ChangeRow[] {
  const query = view.query.trim();
  const single = onlyModule(model);
  if (single) {
    const rows = moduleRows(single, query, view);
    return query && !rows.some((row) => row.kind === "file") ? [] : rows;
  }
  const rows: ChangeRow[] = [];
  for (const module of model.modules) {
    // A module found by its own name shows all it has.
    const named =
      query !== "" && module.searchText.includes(query.toLowerCase());
    const shown = query
      ? named || matchFiles(module.files, query).files.length > 0
      : module.kind === "root" || !module.clean || view.showClean;
    if (!shown) continue;
    const open =
      query !== "" || (view.toggled.get(module.key) ?? module.defaultExpanded);
    rows.push({ key: module.key, kind: "module", module, open });
    if (open) rows.push(...moduleRows(module, named ? "" : query, view));
  }
  if (!query && model.hiddenCleanModuleCount > 0)
    rows.push({
      key: "clean",
      kind: "clean",
      count: model.hiddenCleanModuleCount,
      shown: view.showClean,
    });
  return rows;
}
