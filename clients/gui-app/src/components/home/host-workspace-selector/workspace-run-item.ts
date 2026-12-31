import type {
  WorktreeFolderIntent,
  WorktreeWorkspaceSummary,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";

export type WorkspaceRunMode = "local" | "worktree";

/**
 * The stable per-folder contract feeding the workspace folder rows. Both
 * surfaces (landing + in-epic) build a `ReadonlyArray<WorkspaceRunItem>`; the
 * row controls call its handlers (`onSelectMode`, `onEmit`, `onRemove`,
 * `onLocate`) so the binding / staging / mutation orchestration stays in the
 * surfaces and the renderer only renders.
 */
export interface WorkspaceRunItem {
  readonly key: string;
  readonly displayName: string;
  readonly displayPath: string;
  readonly unresolved: boolean;
  readonly metadataPending: boolean;
  // The bound directory is gone on disk (this row's `workspacePath` is in the
  // owner's host-computed `missingWorktreePaths`). Drives the per-row + summary
  // "missing" indicator; the run itself is gated host-side (send / prepareLaunch
  // reject), this is the proactive surface.
  readonly missing: boolean;
  readonly isGitRepo: boolean;
  readonly mode: WorkspaceRunMode;
  readonly branchLabel: string;
  readonly summary: WorktreeWorkspaceSummary | null;
  readonly currentIntent: WorktreeFolderIntent | null;
  readonly defaultNewBranchName: string;
  // Non-null when this row's `defaultNewBranchName` fell back to the global
  // prefix because the repository's own `.traycer/environment.json` override
  // was invalid or unreadable - visible here so the fallback is never silent,
  // without blocking creation (`resolveEffectiveBranchPrefix`'s warning text,
  // already naming the file to fix).
  readonly branchPrefixWarning: string | null;
  readonly repoIdentifier: WorktreeFolderIntent["repoIdentifier"];
  readonly isPrimary: boolean;
  // Surface capability (same value for every row in a given surface): true
  // for every not-yet-created-owner picker (landing, the fork dialog,
  // the new-conversation modal); false for bound owner rows, where the primary pin is
  // read-only - there is no atomic set-primary RPC for a live binding.
  readonly canChangePrimary: boolean;
  // True for a row that can't act on "Make primary" yet (unresolved /
  // still loading its disk metadata), independent of `canChangePrimary`.
  readonly makePrimaryDisabled: boolean;
  readonly makePrimaryDisabledReason: string | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly modeDisabled: boolean;
  readonly modeDisabledReason: string | null;
  /** True when this row's `currentIntent` is a staged overlay, not the binding. */
  readonly hasStagedIntent?: boolean;
  /** True when `currentIntent` is a worktree the chat still owes and failed to set up. */
  readonly worktreeFailed?: boolean;
  readonly removeDisabled: boolean;
  readonly removeDisabledReason: string | null;
  readonly removePending: boolean;
  /**
   * Set on a row whose removal is a plain removal on a surface that otherwise
   * moves removed folders to Recent: the host has not confirmed this path.
   */
  readonly removeSkipsRecent?: boolean;
  readonly onSelectMode: (mode: WorkspaceRunMode) => void;
  readonly onEmit: (intent: WorktreeFolderIntent) => void;
  readonly onLocate: (() => void) | null;
  readonly onMakePrimary: () => void;
  readonly onRemove: (() => void) | null;
}

/**
 * The path where the chat/terminal actually runs: the adopted worktree path
 * for an imported worktree, the folder's own path for local, or `null` for a
 * new worktree that has not been created yet (no path exists on disk).
 */
export function workspaceRunPath(item: WorkspaceRunItem): string | null {
  const intent = item.currentIntent;
  if (intent?.kind === "local") return item.displayPath;
  if (intent?.kind === "import") return intent.worktreePath;
  if (intent?.kind === "worktree") return null;
  if (item.mode === "local") return item.displayPath;
  return null;
}

export const FAILED_WORKTREE_LABEL = "Worktree · failed";

/** Why the folders cannot be changed while a queued message is edited. */
export const QUEUE_EDIT_FOLDERS_READ_ONLY_NOTE =
  "Update this host to change a queued message's folders.";

/**
 * Why folders cannot be added, removed or given repository settings while a
 * queued message is edited.
 */
export const QUEUE_EDIT_FOLDERS_FIXED_NOTE =
  "Finish editing the queued message first";

/**
 * Copy for a staged (not-yet-committed) folder change, or for an owed worktree
 * that failed. `null` when the row is showing the committed binding.
 */
export function stagedFolderApplyHint(item: WorkspaceRunItem): string | null {
  if (item.worktreeFailed === true) return FAILED_WORKTREE_LABEL;
  const intent = item.currentIntent;
  if (intent === null) {
    return item.mode === "worktree" ? "New worktree · created on send" : null;
  }
  const staged = item.hasStagedIntent === true;
  if (intent.kind === "worktree") {
    const source = workspaceRunBranchSourceLabel(intent);
    return source === null
      ? "New worktree · created on send"
      : `From ${source} · created on send`;
  }
  if (!staged) return null;
  if (intent.kind === "local") return "Local folder · applies on send";
  return `Switch to ${item.branchLabel} · applies on send`;
}

export type FolderLocationValue = "local" | "worktree" | "import";

/**
 * The Location-control value for a folder row. A staged / bound intent's `kind`
 * wins (so an adopted worktree reads as `import`); before any intent resolves, a
 * git folder defaults to a new worktree and a non-git folder to local. Both the
 * Location and Branch controls derive from this so an `import` is never treated
 * as an editable new-worktree branch (`mode` alone can't tell them apart — an
 * import is `mode: "worktree"`).
 */
export function folderLocationValue(
  item: WorkspaceRunItem,
): FolderLocationValue {
  return folderLocationValueFrom(item.currentIntent, item.mode);
}

/** {@link folderLocationValue} from the raw intent + mode (before an item is
 * built), used by the Location-select guard in the surfaces. */
function folderLocationValueFrom(
  currentIntent: WorktreeFolderIntent | null,
  mode: WorkspaceRunMode,
): FolderLocationValue {
  if (currentIntent !== null) return currentIntent.kind;
  return mode === "worktree" ? "worktree" : "local";
}

/**
 * Whether picking `nextMode` in the Location control is a real change. `import`
 * (existing worktree) and a `new` worktree both map to `WorkspaceRunMode
 * "worktree"`, so guarding on the coarse mode alone makes "switch existing → new
 * worktree" a no-op. Comparing the intent KIND fixes that: "New worktree"
 * (`nextMode "worktree"`) is a change from both `local` and `import`, and
 * re-picking the active kind stays a no-op (so it never resets a staged branch).
 */
export function locationSelectionChanges(
  nextMode: WorkspaceRunMode,
  currentIntent: WorktreeFolderIntent | null,
  currentMode: WorkspaceRunMode,
): boolean {
  const current = folderLocationValueFrom(currentIntent, currentMode);
  return nextMode === "local" ? current !== "local" : current !== "worktree";
}

/** The branch the folder's own checkout is on. */
export function branchForSummary(
  summary: WorktreeWorkspaceSummaryV15 | null,
): string | null {
  if (summary === null) return null;
  const mainEntry = summary.worktrees.find((w) => w.isMain) ?? null;
  return mainEntry?.branch ?? summary.mainBranch ?? null;
}

/**
 * The branch label shown on a folder row / summary. A new worktree reads as the
 * new branch it will create; its source is secondary context supplied by
 * {@link workspaceRunBranchSourceLabel}. `local` falls back to the checkout's
 * current branch; an `import` reads the adopted on-disk worktree's branch (or
 * its folder name when headless).
 */
export function workspaceRunBranchLabel(input: {
  readonly mode: WorkspaceRunMode;
  readonly currentBranch: string | null;
  readonly currentIntent: WorktreeFolderIntent | null;
  readonly diskWorktrees: ReadonlyArray<{
    readonly worktreePath: string;
    readonly branch: string | null;
  }>;
}): string {
  if (input.mode === "local") return input.currentBranch ?? "Local";
  if (input.currentIntent === null) return input.currentBranch ?? "Worktree";
  if (input.currentIntent.kind === "local")
    return input.currentBranch ?? "Local";
  if (input.currentIntent.kind === "worktree") {
    // Both a `new` fork and an `existing` checkout read as the branch the
    // worktree will run on; a `new` fork's SOURCE is separate, secondary
    // context supplied by `workspaceRunBranchSourceLabel`.
    return input.currentIntent.branch.name;
  }
  const importIntent = input.currentIntent;
  const matching =
    input.diskWorktrees.find(
      (worktree) => worktree.worktreePath === importIntent.worktreePath,
    ) ?? null;
  if (matching?.branch !== null && matching?.branch !== undefined) {
    return matching.branch;
  }
  return workspaceFolderName(importIntent.worktreePath);
}

/**
 * The branch an adopted (`import`) worktree was forked from, best effort:
 * the disk entry's own `sourceBranch`, else the main checkout's branch, else
 * the repository's main branch. `null` when the row is not an import or its
 * disk metadata is not disk truth yet.
 *
 * `summary === null` is not the whole of that second condition: a pending row
 * carries the binding-entry fallback (or a cache-served listing) whose
 * `resolvedAt` is null, and `workspaceSummaryFromBindingEntry` builds its one
 * entry from the BINDING - no `sourceBranch`, `isMain: false`, and a
 * `mainBranch` taken from the folder's own checkout. Reading provenance off
 * that answers with a branch that is not the source. Pending metadata is
 * never rendered as disk truth here either, so omit the source instead.
 */
export function importedWorktreeSourceBranch(
  item: WorkspaceRunItem,
): string | null {
  const intent = item.currentIntent;
  if (intent?.kind !== "import" || item.summary === null) return null;
  if (item.metadataPending) return null;
  const matching =
    item.summary.worktrees.find(
      (worktree) => worktree.worktreePath === intent.worktreePath,
    ) ?? null;
  const mainEntry = item.summary.worktrees.find((worktree) => worktree.isMain);
  return matching?.sourceBranch ?? mainEntry?.branch ?? item.summary.mainBranch;
}

/** Secondary source context for a new-worktree target label. */
export function workspaceRunBranchSourceLabel(
  intent: WorktreeFolderIntent | null,
): string | null {
  if (intent?.kind !== "worktree" || intent.branch.type !== "new") return null;
  return intent.branch.carryUncommittedChanges
    ? `Working tree · ${intent.branch.source}`
    : intent.branch.source;
}

/**
 * Muted, borderless trigger styling shared by the folder-row controls (Location,
 * Branch) so they match the host picker and the older folder chip — no border,
 * secondary text, subtle hover. Branch callers raise their selected value to
 * medium-emphasis foreground. Pass through `cn(...)`.
 */
// The row grid owns each control's width. Filling its minmax(0, …) track keeps
// intrinsic label widths from increasing a modal or submenu's minimum width;
// labels truncate inside the control instead.
// Resting tone is secondary muted text by default; a mount can set `--fc-text`
// to brighten location labels (e.g. fork / terminal panels).
export const FOLDER_CONTROL_TRIGGER_CLASS =
  // A disabled control (active-run lock / non-git folder) keeps the same text
  // tone. Its affordance is the not-allowed cursor + no hover-brighten + the
  // rebind tooltip, rather than another layer of fading.
  "inline-flex w-full max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-ui-sm text-[color:var(--fc-text,var(--color-muted-foreground))] transition-[background-color,color] hover:bg-accent/50 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[color:var(--fc-text,var(--color-muted-foreground))] aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-[color:var(--fc-text,var(--color-muted-foreground))] data-[state=open]:bg-accent/50 data-[state=open]:text-foreground";

// The ⚙ scripts button opens the modal in every mode with no per-folder
// "configured" indicator, so no scripts-content derivation lives here.
