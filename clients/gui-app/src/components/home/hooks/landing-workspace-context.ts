import {
  captureDraftOwnerLifetime,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { useMemo, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  WorktreeBindingWorkspaceMode,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  cachedFolderSummariesSettled,
  readCachedDefaultWorktreeIntent,
} from "@/lib/worktree/cached-default-worktree-intent";
import { effectiveWorktreeIntent } from "@/lib/worktree/effective-worktree-intent";
import { orderFoldersPrimaryFirst } from "@/lib/worktree/resolve-primary-path";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import {
  useLandingDraftStore,
  type LandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
  type WorkspaceFolderInfo,
} from "@/stores/workspace/workspace-folders-store";
import {
  readStagedWorktreeIntent,
  stagedWorktreeIntentIsSuspended,
  stagedWorktreeIntentRevision,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

export const WORKTREE_WAIT_HINT = "Checking whether the worktree is available.";

export interface LandingWorkspaceContext {
  readonly lifetime: AccountWriteLifetime;
  readonly draftLifetime: DraftOwnerLifetime | null;
  readonly workspaceFolders: ReadonlyArray<string>;
  readonly workspaceFolderInfoByPath: Readonly<
    Record<string, WorkspaceFolderInfo>
  >;
  readonly worktreeIntent: WorktreeIntent | null;
  /** Release only the pick this launch captured, if no later edit replaced it. */
  readonly stagedPick: {
    readonly key: WorktreeStagingKey;
    readonly revision: number;
    readonly intent: WorktreeIntent;
  } | null;
  /** Whether every folder's cached summary has resolved on `hostId`. */
  readonly folderSummariesSettled: boolean;
  readonly worktreeIntentSuspended: boolean;
  readonly workspaceMode: WorktreeBindingWorkspaceMode;
  readonly draftId: string | null;
  // The DISPATCH-TIME host this context was read for - the same one its folder
  // bucket and cached default intent came from. Carried rather than re-read at
  // the write, so a host switch landing mid-dispatch cannot file this launch's
  // remembered worktree intent under the host that just became active.
  readonly hostId: string | null;
}

export function readLandingWorkspaceContext(
  draftId: string | null,
  queryClient: QueryClient,
  hostId: string | null,
): LandingWorkspaceContext {
  const lifetime = captureAccountWriteLifetime();
  const draftLifetime = captureDraftOwnerLifetime();
  const draftState = useLandingDraftStore.getState();
  const activeDraft =
    draftId === null
      ? null
      : (draftState.drafts.find((draft) => draft.id === draftId) ?? null);
  const exactDraftId = activeDraft?.id ?? null;
  const landingStagingKey: WorktreeStagingKey = {
    surface: "landing",
    hostId,
    draftId: exactDraftId,
  };
  const stagedWorktreeIntent = readStagedWorktreeIntent(landingStagingKey);
  const stagedPick =
    stagedWorktreeIntent === null
      ? null
      : {
          key: landingStagingKey,
          intent: stagedWorktreeIntent,
          revision: stagedWorktreeIntentRevision(landingStagingKey),
        };
  const worktreeIntentSuspended =
    stagedWorktreeIntentIsSuspended(landingStagingKey);
  if (activeDraft !== null) {
    return {
      lifetime,
      draftLifetime,
      ...canonicalLaunchWorkspace(
        activeDraft.workspace,
        stagedWorktreeIntent,
        readCachedDefaultWorktreeIntent(
          queryClient,
          hostId,
          activeDraft.workspace,
        ),
      ),
      workspaceFolderInfoByPath: activeDraft.workspace.folderInfoByPath,
      folderSummariesSettled: cachedFolderSummariesSettled(
        queryClient,
        hostId,
        activeDraft.workspace,
      ),
      worktreeIntentSuspended,
      stagedPick,
      draftId: exactDraftId,
      hostId,
    };
  }
  // The launch host's own folder bucket - the same `hostId` the cached
  // default-intent read below is keyed by.
  const globalBucket = selectWorkspaceFoldersBucket(
    useWorkspaceFoldersStore.getState(),
    hostId,
  );
  const globalWorkspace = {
    folders: globalBucket.folders,
    folderInfoByPath: globalBucket.folderInfoByPath,
    primaryPath: globalBucket.primaryPath,
  };
  return {
    lifetime,
    draftLifetime,
    ...canonicalLaunchWorkspace(
      globalWorkspace,
      stagedWorktreeIntent,
      readCachedDefaultWorktreeIntent(queryClient, hostId, globalWorkspace),
    ),
    workspaceFolderInfoByPath: globalBucket.folderInfoByPath,
    folderSummariesSettled: cachedFolderSummariesSettled(
      queryClient,
      hostId,
      globalWorkspace,
    ),
    worktreeIntentSuspended,
    stagedPick,
    draftId: null,
    hostId,
  };
}

// Launch-boundary canonicalization shared by the draft and global paths, and
// the same `effectiveWorktreeIntent` the new-conversation modal and every
// seeded launcher route through: give each folder exactly one entry -
// synthesizing a `local` default for a folder that never reached the staging
// store - drop entries whose folder left the workspace, and stamp `isPrimary`
// from the resolved primary rather than the staged bit.
//
// The synthesis is what keeps a primary switch onto a NON-GIT folder honest.
// Non-git folders are never auto-staged, so restamping alone would flip the
// only staged (git) entry to `isPrimary: false` with nothing taking its
// place, sending a zero-primary intent.
//
// A nothing-staged launch only stays `null` when the cached workspace summaries
// do not identify a resolved git folder. When the picker is visibly showing its
// derived "New worktree" default but branch-dependent memory is still being
// validated, `cachedDefaultWorktreeIntent` closes that transient gap at the
// submit boundary without trusting the unvalidated remembered branch.
function canonicalLaunchWorkspace(
  workspace: LandingDraftWorkspaceSnapshot,
  stagedWorktreeIntent: WorktreeIntent | null,
  cachedDefaultWorktreeIntent: WorktreeIntent | null,
): {
  readonly workspaceFolders: ReadonlyArray<string>;
  readonly worktreeIntent: WorktreeIntent | null;
  readonly workspaceMode: WorktreeBindingWorkspaceMode;
} {
  const worktreeIntent =
    stagedWorktreeIntent === null && cachedDefaultWorktreeIntent === null
      ? null
      : effectiveWorktreeIntent({
          workspace,
          seedIntent: cachedDefaultWorktreeIntent,
          stagedIntent: stagedWorktreeIntent,
        });
  return {
    workspaceFolders: orderFoldersPrimaryFirst(
      workspace.folders,
      workspace.primaryPath,
    ),
    worktreeIntent,
    workspaceMode: deriveWorkspaceMode(
      workspace.folders.length,
      worktreeIntent,
    ),
  };
}

/** The workspace a landing Send launches its agent with. */
interface LandingLaunchWorkspace {
  readonly workspaceMode: WorktreeBindingWorkspaceMode;
  readonly worktreeIntent: WorktreeIntent | null;
  /** Primary first. */
  readonly workspaceFolders: ReadonlyArray<string>;
}

interface LaunchWorkspaceSource {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly read: () => LandingLaunchWorkspace | null;
}

const DISABLED_SOURCE: LaunchWorkspaceSource = {
  subscribe: () => () => undefined,
  read: () => null,
};

/**
 * The workspace a Send of `draftId` on `hostId` would launch with, read as
 * that Send reads it (`readLandingWorkspaceContext`) and kept current while
 * `enabled`. Null while not enabled; while the staged worktree intent is
 * suspended, which refuses that Send; and while a draft in folders with no
 * intent waits for their summaries, whose answer decides what the chat runs.
 * Through that wait a stream opened for an earlier launch stays open.
 */
export function useLandingLaunchWorkspace(
  draftId: string | null,
  hostId: string | null,
  enabled: boolean,
): LandingLaunchWorkspace | null {
  const queryClient = useQueryClient();
  const source = useMemo(
    () =>
      enabled
        ? launchWorkspaceSource(queryClient, draftId, hostId)
        : DISABLED_SOURCE,
    [draftId, enabled, hostId, queryClient],
  );
  return useSyncExternalStore(source.subscribe, source.read, source.read);
}

/**
 * Re-reads the launch workspace only after one of its inputs moved, and keeps
 * the previous object while the value is the same, so a keystroke (which
 * rewrites the draft row) neither recomputes it nor hands out a new one.
 */
function launchWorkspaceSource(
  queryClient: QueryClient,
  draftId: string | null,
  hostId: string | null,
): LaunchWorkspaceSource {
  let stale = true;
  let current: {
    readonly key: string;
    readonly workspace: LandingLaunchWorkspace | null;
  } = { key: "", workspace: null };
  const read = (): LandingLaunchWorkspace | null => {
    if (!stale) return current.workspace;
    stale = false;
    const context = readLandingWorkspaceContext(draftId, queryClient, hostId);
    // Folders with no intent start their agent on Local rows
    // (`startIntentOf`), which is what the chat runs only once their summaries
    // say none is a git folder with a fork source; until they answer, no start.
    const summariesPending =
      context.worktreeIntent === null && !context.folderSummariesSettled;
    const workspace =
      context.worktreeIntentSuspended || summariesPending
        ? null
        : {
            workspaceMode: context.workspaceMode,
            worktreeIntent: context.worktreeIntent,
            workspaceFolders: context.workspaceFolders,
          };
    const key = JSON.stringify(workspace);
    if (key !== current.key) current = { key, workspace };
    return current.workspace;
  };
  const draftWorkspace = (): LandingDraftWorkspaceSnapshot | null =>
    draftId === null
      ? null
      : (useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.workspace ?? null);
  const subscribe = (onChange: () => void): (() => void) => {
    const changed = (): void => {
      stale = true;
      onChange();
    };
    // Whatever moved between the first read and this subscription counts.
    stale = true;
    let workspace = draftWorkspace();
    const stopDraft = useLandingDraftStore.subscribe(() => {
      const next = draftWorkspace();
      if (next === workspace) return;
      workspace = next;
      changed();
    });
    let branchPrefix = useSettingsStore.getState().worktreeBranchPrefix;
    const stopSettings = useSettingsStore.subscribe((state) => {
      if (state.worktreeBranchPrefix === branchPrefix) return;
      branchPrefix = state.worktreeBranchPrefix;
      changed();
    });
    const stopStaging = useWorktreeIntentStagingStore.subscribe(changed);
    const stopFolders = useWorkspaceFoldersStore.subscribe(changed);
    const stopQueries = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== "added" &&
        event.type !== "removed" &&
        event.type !== "updated"
      ) {
        return;
      }
      if (isWorkspaceSummaryKey(event.query.queryKey)) changed();
    });
    return () => {
      stopDraft();
      stopSettings();
      stopStaging();
      stopFolders();
      stopQueries();
    };
  };
  return { subscribe, read };
}

/** A `worktree.listByWorkspacePaths` key, whose answers seed the default intent. */
function isWorkspaceSummaryKey(queryKey: unknown): boolean {
  return (
    Array.isArray(queryKey) &&
    hostQueryKeys.matchesMethodOnAnyHost(
      queryKey,
      "worktree.listByWorkspacePaths",
    )
  );
}
