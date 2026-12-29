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
  readonly wasTargetPrimary: boolean;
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

function repoChanged(saved: Folder, current: Folder): boolean {
  return (
    saved.repoIdentifier !== null &&
    current.repoIdentifier !== null &&
    repoKey(saved) !== repoKey(current)
  );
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

interface TargetFolders {
  readonly entries: readonly WorktreeBindingEntry[];
  readonly mappings: readonly WorkspaceRepoPathMapping[];
  readonly summaries: ReadonlyMap<string, Summary>;
}

function liveFolders({ entries, mappings, summaries }: TargetFolders) {
  // A saved path is a hint. A Local binding can lack an ID even for Git,
  // and a different clone (or a plain folder) can now occupy a mapped path.
  const kept = new Map<string, WorktreeBindingEntry>();
  const live = new Map<string, Summary>();
  for (const entry of entries) {
    const summary = summaries.get(entry.workspacePath);
    if (summary?.presence === "present" && !repoChanged(entry, summary))
      kept.set(entry.workspacePath, {
        ...entry,
        repoIdentifier: summary.repoIdentifier,
      });
  }
  for (const mapping of mappings) {
    const summary = summaries.get(mapping.workspacePath);
    if (
      summary?.presence === "present" &&
      summary.repoIdentifier !== null &&
      repoKey(summary) === repoKey(mapping)
    )
      live.set(mapping.workspacePath, summary);
  }
  return { kept, candidates: Array.from(live.values()) };
}

export function moveRows(
  sources: readonly SourceFolder[],
  target: TargetFolders,
  edits: MoveEdits,
): MoveRow[] {
  const { kept, candidates } = liveFolders(target);
  const retained = Array.from(kept.values());
  const rows: MoveRow[] = [];
  // A new mapping can appear while preparing a selection. Reserve explicit
  // choices first so no automatic or retained row can claim their path.
  const reserved = new Map<string, string>();
  for (const [key, edit] of edits) {
    if (edit !== null) reserved.set(edit.folder.workspacePath, key);
  }
  const remaining = new Map(edits);
  function add(
    key: string,
    source: SourceFolder | null,
    prior: WorktreeBindingEntry | null,
    fallback: Folder | null,
  ) {
    const edit = remaining.get(key);
    remaining.delete(key);
    let folder = edit === undefined ? fallback : (edit?.folder ?? null);
    if (folder !== null) {
      const owner = reserved.get(folder.workspacePath);
      if (owner !== undefined && owner !== key) folder = null;
      else reserved.set(folder.workspacePath, key);
    }
    if (source === null && folder === null) return;
    rows.push({
      key,
      source,
      kept: edit === undefined && folder !== null ? prior : null,
      wasTargetPrimary: prior?.isPrimary === true,
      folder,
      choice: folder === null ? null : (edit?.choice ?? null),
      removed: edit === null,
    });
  }
  for (const source of sources) {
    const previous = matching(retained, source);
    const matches = matching(candidates, source);
    const unique = matching(sources, source).length === 1;
    const prior =
      unique &&
      previous.length === 1 &&
      !edits.has("kept:" + previous[0].workspacePath)
        ? previous[0]
        : null;
    if (prior !== null) kept.delete(prior.workspacePath);
    const mapped =
      unique && previous.length === 0 && matches.length === 1
        ? matches[0]
        : null;
    add("source:" + source.workspacePath, source, prior, prior ?? mapped);
  }
  for (const entry of kept.values())
    add("kept:" + entry.workspacePath, null, entry, entry);
  // Keep explicit choices even if their source row disappeared on retry.
  for (const key of remaining.keys()) add(key, null, null, null);
  return rows;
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
  if (repoChanged(row.folder, summary)) return null;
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

export function moveIntent(
  pairs: readonly MovePair[],
  edits: MoveEdits,
): WorktreeIntent | undefined {
  const selected = pairs.filter((pair) => pair.intent !== null);
  // Only a deliberate removal may omit an edited row, even after a fresh
  // read loses its folder or worktree.
  const resolved = new Set(selected.map(({ row }) => row.key));
  for (const [key, edit] of edits) {
    if (edit !== null && !resolved.has(key)) return undefined;
  }
  const primary = (
    selected.find(({ row }) => row.wasTargetPrimary) ??
    selected.find(({ row }) => row.source?.isPrimary) ??
    selected.at(0)
  )?.row.key;
  return {
    entries: selected.flatMap(({ row, intent }) =>
      intent === null ? [] : [{ ...intent, isPrimary: row.key === primary }],
    ),
  };
}
