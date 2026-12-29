import type {
  WorktreeBindingEntry,
  WorktreeBranch,
  WorktreeFolderIntent,
  WorktreeIntent,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import type { WorkspaceRepoPathMapping } from "@traycer/protocol/host/workspace/unary-schemas";
import { formatRepoIdentifier } from "@traycer/protocol/host/epic/unary-schemas";

export type Summary = WorktreeWorkspaceSummaryV15;
export type Folder = Pick<
  WorktreeBindingEntry,
  "workspacePath" | "repoIdentifier"
>;

export interface SourceFolder extends Folder {
  readonly mode: WorktreeBindingEntry["mode"];
  readonly isPrimary: boolean;
  readonly branch: string | null;
}

export interface MoveRow {
  readonly key: string;
  readonly source: SourceFolder | null;
  readonly kept: WorktreeBindingEntry | null;
  readonly folder: Folder | null;
  readonly choice: WorktreeFolderIntent | null;
  readonly removed: boolean;
}

export type MoveEdits = ReadonlyMap<
  string,
  { folder: Folder; choice: WorktreeFolderIntent | null } | null
>;

function repoKey(folder: Folder): string | null {
  return folder.repoIdentifier === null
    ? null
    : formatRepoIdentifier(folder.repoIdentifier).toLowerCase();
}

function matching<T extends Folder>(
  folders: readonly T[],
  folder: Folder,
): T[] {
  const repo = repoKey(folder);
  return repo === null
    ? []
    : folders.filter((candidate) => repoKey(candidate) === repo);
}

export function checkedOutBranch(
  summary: Summary,
  worktreePath: string | null,
): string | null {
  const checkout = summary.worktrees.find((w) =>
    worktreePath === null ? w.isMain : w.worktreePath === worktreePath,
  );
  return checkout === undefined && worktreePath === null
    ? summary.mainBranch
    : (checkout?.branch ?? null);
}

export function moveRows(
  sources: readonly SourceFolder[],
  kept: readonly WorktreeBindingEntry[],
  mappings: readonly WorkspaceRepoPathMapping[],
  edits: MoveEdits,
): MoveRow[] {
  // Preparing a picked folder can also publish a new repository mapping.
  // It must not silently claim a second row when that lookup refreshes.
  const chosen = new Set(
    Array.from(edits.values(), (edit) => edit?.folder.workspacePath),
  );
  const rows: MoveRow[] = [];
  const paired = new Set<WorktreeBindingEntry>();
  for (const source of sources) {
    const previous = matching(kept, source);
    const candidates = matching(mappings, source);
    const unique = matching(sources, source).length === 1;
    const prior = unique && previous.length === 1 ? previous[0] : null;
    if (prior !== null) paired.add(prior);
    rows.push({
      key: "source:" + source.workspacePath,
      source,
      kept: prior,
      folder:
        prior ??
        (unique &&
        previous.length === 0 &&
        candidates.length === 1 &&
        !chosen.has(candidates[0].workspacePath)
          ? candidates[0]
          : null),
      choice: null,
      removed: false,
    });
  }
  for (const entry of kept) {
    if (!paired.has(entry))
      rows.push({
        key: "kept:" + entry.workspacePath,
        source: null,
        kept: entry,
        folder: entry,
        choice: null,
        removed: false,
      });
  }
  for (const [key, edit] of edits) {
    if (key.startsWith("added:") && edit !== null)
      rows.push({
        key,
        source: null,
        kept: null,
        folder: edit.folder,
        choice: edit.choice,
        removed: false,
      });
  }
  return rows.flatMap((row) => {
    const edit = edits.get(row.key);
    if (edit === undefined) return [row];
    if (edit === null)
      return row.source === null
        ? []
        : [{ ...row, folder: null, removed: true }];
    return [{ ...row, kept: null, folder: edit.folder, choice: edit.choice }];
  });
}

export function branchIntent(
  summary: Summary,
  branch: WorktreeBranch,
): WorktreeFolderIntent {
  const base = {
    workspacePath: summary.workspacePath,
    repoIdentifier: summary.repoIdentifier,
    isPrimary: false,
  };
  const name = shortBranch(branch);
  const checkout = summary.worktrees.find((w) => w.branch === name);
  if (checkout?.isMain) return { ...base, kind: "local" };
  if (checkout !== undefined)
    return { ...base, kind: "import", worktreePath: checkout.worktreePath };
  return {
    ...base,
    kind: "worktree",
    scripts: null,
    branch: branch.isRemoteOnly
      ? {
          type: "new",
          source: branch.name,
          name,
          carryUncommittedChanges: false,
          collision: "fail",
        }
      : { type: "existing", name },
  };
}

function shortBranch(branch: WorktreeBranch): string {
  return branch.isRemoteOnly
    ? branch.name.slice(branch.name.indexOf("/") + 1)
    : branch.name;
}

export function rowIntent(
  row: MoveRow,
  summary: Summary,
  branches: readonly WorktreeBranch[],
): WorktreeFolderIntent | null {
  if (summary.presence === "absent" || row.folder === null) return null;
  if (
    row.folder.repoIdentifier !== null &&
    summary.repoIdentifier !== null &&
    repoKey(summary) !== repoKey(row.folder)
  )
    return null;
  const choice = row.choice;
  if (choice !== null) {
    if (
      choice.kind === "import" &&
      !summary.worktrees.some((w) => w.worktreePath === choice.worktreePath)
    )
      return null;
    return choice;
  }
  const base = {
    workspacePath: summary.workspacePath,
    repoIdentifier: summary.repoIdentifier,
    isPrimary: false,
  };
  if (row.kept !== null) {
    if (row.kept.mode === "worktree" && row.kept.worktreePath !== null) {
      const path = row.kept.worktreePath;
      if (summary.worktrees.some((w) => w.worktreePath === path))
        return { ...base, kind: "import", worktreePath: path };
    } else return { ...base, kind: "local" };
  }
  return defaultLocation(row.source, summary, branches);
}

function defaultLocation(
  source: SourceFolder | null,
  summary: Summary,
  branches: readonly WorktreeBranch[],
): WorktreeFolderIntent {
  const name = source?.mode === "worktree" ? source.branch : null;
  if (name !== null && summary.isGitRepo) {
    const checked = summary.worktrees.find((w) => w.branch === name);
    const branch =
      branches.find((b) => !b.isRemoteOnly && b.name === name) ??
      branches.find((b) => shortBranch(b) === name);
    if (checked !== undefined || branch !== undefined)
      return branchIntent(
        summary,
        branch ?? { name, isCurrent: false, isRemoteOnly: false },
      );
  }
  return {
    workspacePath: summary.workspacePath,
    repoIdentifier: summary.repoIdentifier,
    isPrimary: false,
    kind: "local",
  };
}

export interface MovePair {
  readonly row: MoveRow;
  readonly summary: Summary | null;
  readonly branches: readonly WorktreeBranch[];
  readonly intent: WorktreeFolderIntent | null;
}

export function moveIntent(pairs: readonly MovePair[]): WorktreeIntent {
  const selected = pairs.filter((pair) => pair.intent !== null);
  const primary = (
    selected.find(({ row }) => row.kept?.isPrimary) ??
    selected.find(({ row }) => row.source?.isPrimary) ??
    selected.at(0)
  )?.row.key;
  return {
    entries: selected.flatMap(({ row, intent }) =>
      intent === null ? [] : [{ ...intent, isPrimary: row.key === primary }],
    ),
  };
}
