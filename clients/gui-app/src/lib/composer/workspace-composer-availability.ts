import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import type { ResolvedFolder } from "@/lib/workspace/resolved-folder";

/**
 * Workspace-backed composers need two separate facts:
 * - whether submit/launch should be allowed
 * - what tooltip, if any, explains a disabled state
 *
 * Keeping those as a typed status prevents a transient "no hint" state from
 * accidentally becoming "send is allowed."
 */
export type WorkspaceComposerAvailability =
  | {
      readonly status: "ready";
      readonly disabledHint: null;
    }
  | {
      readonly status: "checking";
      readonly disabledHint: string;
    }
  | {
      readonly status: "blocked";
      readonly disabledHint: string;
    }
  | {
      // Missing paths that block send take priority over ready. Show the
      // hint and flag picker rows. Visible chats with an active binding
      // can refresh worktree.getBinding on focus or activation to recover
      // without a send. The host rechecks on send for races and sends
      // outside the composer.
      readonly status: "worktree-missing";
      readonly disabledHint: string;
      readonly missingWorkspacePaths: ReadonlyArray<string>;
    };

export const WORKSPACE_COMPOSER_READY: WorkspaceComposerAvailability = {
  status: "ready",
  disabledHint: null,
};

export const NO_WORKSPACE_FOLDER_HINT = "Link at least one folder to start.";
export const NO_BOUND_WORKSPACE_FOLDER_HINT =
  "Link at least one folder to continue.";
export const UNRESOLVED_WORKSPACE_FOLDER_HINT =
  "Locate the selected folder on this host to continue.";
export const CHECKING_WORKSPACE_FOLDER_HINT = "Checking folders on this host.";
export const WORKSPACE_FOLDER_CHECK_FAILED_HINT =
  "Couldn't check folders on this host. Return to the app to retry.";

/**
 * Name missing folders as the host's `worktreeMissingMessage` does
 * so the hint and send rejection point to the same paths.
 *
 * `missingWorkspacePaths` are binding-entry KEYS (that is what the host's
 * `missingWorktreePaths` signal carries, so the picker chip can match its row),
 * but for a worktree-mode entry the key is the source repo and the directory
 * that actually vanished is its sibling worktree. Naming the key alone sends
 * the reader to a folder that is still on disk, so the binding is mapped here
 * to name the run directory — the same two-audience split the host makes.
 */
export function worktreeMissingComposerHint(
  missingWorkspacePaths: ReadonlyArray<string>,
  binding: WorktreeBinding | null,
): string {
  const list = missingWorkspacePaths
    .map((workspacePath) => describeMissingBoundFolder(workspacePath, binding))
    .join(", ");
  return missingWorkspacePaths.length === 1
    ? `A bound folder is missing on disk: ${list}. Restore it, or pick another folder in the folder picker, to send.`
    : `Bound folders are missing on disk: ${list}. Restore them, or pick others in the folder picker, to send.`;
}

function describeMissingBoundFolder(
  workspacePath: string,
  binding: WorktreeBinding | null,
): string {
  const runDirectory = runDirectoryForWorkspacePath(workspacePath, binding);
  return runDirectory === null
    ? workspacePath
    : `${runDirectory} (the worktree bound to ${workspacePath})`;
}

/**
 * Match the host's `entryRunDirectory` for checks and launch. A nonempty
 * `worktreePath` wins even on stale Local rows, unlike mode-aware lookup.
 * Return null to show the key when no distinct run directory is known.
 */
function runDirectoryForWorkspacePath(
  workspacePath: string,
  binding: WorktreeBinding | null,
): string | null {
  const entry = binding?.entries.find(
    (candidate) => candidate.workspacePath === workspacePath,
  );
  const worktreePath = entry?.worktreePath ?? null;
  if (worktreePath === null || worktreePath.length === 0) return null;
  return worktreePath === workspacePath ? null : worktreePath;
}

const NO_EFFECTIVE_MISSING_WORKTREE_PATHS: ReadonlyArray<string> = [];

export function effectiveMissingWorktreePaths(
  missingWorktreePaths: ReadonlyArray<string>,
  changedWorkspacePaths: ReadonlySet<string>,
): ReadonlyArray<string> {
  if (changedWorkspacePaths.size === 0) return missingWorktreePaths;
  const next = missingWorktreePaths.filter(
    (path) => !changedWorkspacePaths.has(path),
  );
  if (next.length === missingWorktreePaths.length) return missingWorktreePaths;
  if (next.length === 0) return NO_EFFECTIVE_MISSING_WORKTREE_PATHS;
  return next;
}

const WORKSPACE_COMPOSER_CHECKING: WorkspaceComposerAvailability = {
  status: "checking",
  disabledHint: CHECKING_WORKSPACE_FOLDER_HINT,
};

const WORKSPACE_COMPOSER_EMPTY: WorkspaceComposerAvailability = {
  status: "blocked",
  disabledHint: NO_WORKSPACE_FOLDER_HINT,
};

const WORKSPACE_COMPOSER_UNBOUND: WorkspaceComposerAvailability = {
  status: "blocked",
  disabledHint: NO_BOUND_WORKSPACE_FOLDER_HINT,
};

const WORKSPACE_COMPOSER_UNRESOLVED: WorkspaceComposerAvailability = {
  status: "blocked",
  disabledHint: UNRESOLVED_WORKSPACE_FOLDER_HINT,
};

export const WORKSPACE_COMPOSER_RESOLUTION_ERROR: WorkspaceComposerAvailability =
  {
    status: "blocked",
    disabledHint: WORKSPACE_FOLDER_CHECK_FAILED_HINT,
  };

export function workspaceComposerCanStart(
  availability: WorkspaceComposerAvailability,
): boolean {
  return availability.status === "ready";
}

function deriveWorkspaceFoldersAvailability(
  folders: ReadonlyArray<ResolvedFolder>,
  isResolving: boolean,
  didResolutionFail: boolean,
  allowEmptyFolders: boolean,
): WorkspaceComposerAvailability {
  if (isResolving) return WORKSPACE_COMPOSER_CHECKING;
  if (didResolutionFail) return WORKSPACE_COMPOSER_RESOLUTION_ERROR;
  if (!allowEmptyFolders && folders.length === 0) {
    return WORKSPACE_COMPOSER_EMPTY;
  }
  if (folders.some((folder) => folder.kind === "unresolved")) {
    return WORKSPACE_COMPOSER_UNRESOLVED;
  }
  return WORKSPACE_COMPOSER_READY;
}

export function deriveResolvedWorkspaceAvailability(
  folders: ReadonlyArray<ResolvedFolder>,
  isResolving: boolean,
  didResolutionFail: boolean,
): WorkspaceComposerAvailability {
  return deriveWorkspaceFoldersAvailability(
    folders,
    isResolving,
    didResolutionFail,
    false,
  );
}

export function deriveFolderlessAllowedWorkspaceAvailability(
  folders: ReadonlyArray<ResolvedFolder>,
  isResolving: boolean,
  didResolutionFail: boolean,
): WorkspaceComposerAvailability {
  return deriveWorkspaceFoldersAvailability(
    folders,
    isResolving,
    didResolutionFail,
    true,
  );
}

/**
 * What the chat tile knows of the epic's folder listing. `count` is `null`
 * until the listing has answered; `didResolutionFail` tells a `null` that is a
 * failed fetch from one that is still pending.
 */
export interface EpicWorkspaceListing {
  readonly count: number | null;
  readonly didResolutionFail: boolean;
}

/**
 * The missing bound folders that block Send. None when the chat's host is
 * known to recover such a run: the host then decides at the send whether to
 * recover or refuse, and its refusal is what the person sees.
 */
export function sendBlockingMissingWorktreePaths(
  missingWorktreePaths: ReadonlyArray<string>,
  hostRecoversMissing: boolean,
): ReadonlyArray<string> {
  return hostRecoversMissing ? [] : missingWorktreePaths;
}

export function deriveWorktreeBindingWorkspaceAvailability(
  binding: WorktreeBinding | null,
  bindingResolved: boolean,
  epicWorkspaces: EpicWorkspaceListing,
  missingWorktreePaths: ReadonlyArray<string>,
): WorkspaceComposerAvailability {
  if (!bindingResolved) return WORKSPACE_COMPOSER_CHECKING;
  if (missingWorktreePaths.length > 0) {
    return {
      status: "worktree-missing",
      disabledHint: worktreeMissingComposerHint(missingWorktreePaths, binding),
      missingWorkspacePaths: missingWorktreePaths,
    };
  }
  if (binding?.workspaceMode === "folderless") {
    return WORKSPACE_COMPOSER_READY;
  }
  if (binding !== null && binding.entries.length > 0) {
    return WORKSPACE_COMPOSER_READY;
  }
  // No per-chat binding row: the chat runs in local mode against the epic's
  // workspace folders. The host's `deriveProviderDirectories` falls back to
  // the epic workspace context when the binding is empty, so submit is allowed
  // as long as the epic has at least one folder linked. Gating only on the
  // per-owner binding would block freshly-created chats that never carried a
  // `worktreeIntent` (e.g. created from the epic sidebar).
  // A failed listing has settled, so waiting would leave the hint stuck.
  if (epicWorkspaces.count === null) {
    return epicWorkspaces.didResolutionFail
      ? WORKSPACE_COMPOSER_RESOLUTION_ERROR
      : WORKSPACE_COMPOSER_CHECKING;
  }
  if (epicWorkspaces.count === 0) return WORKSPACE_COMPOSER_UNBOUND;
  return WORKSPACE_COMPOSER_READY;
}
