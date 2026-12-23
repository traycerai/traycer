import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  captureRestoredFolderSeedLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import type {
  WorktreeFolderIntent,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
} from "@/stores/workspace/workspace-folders-store";
import type { WorkspaceFolderInfo } from "@/stores/workspace/workspace-folders-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  mergeLandingDraftWorkspaceFolders,
  removeLandingDraftWorkspaceFolder,
  setLandingDraftWorkspacePrimary,
  useLandingDraftStore,
  type LandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  applyWorktreeStagingWrite,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { resolvePrimaryPath } from "@/lib/worktree/resolve-primary-path";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";

export interface PrimaryRemovalTransition {
  // Whether removing the folder demoted-and-reassigned primary to a
  // different remaining folder (the removed folder WAS primary, and at
  // least one folder remains). `false` for a secondary removal, or a
  // removal that empties the workspace.
  readonly primaryChanged: boolean;
  readonly newPrimaryName: string | null;
}

export interface HomeWorkspaceSource {
  readonly source: LandingDraftWorkspaceSnapshot | null;
  readonly capturedIntent: WorktreeIntent | null;
  /** Current folders from the active draft/modal/seed/global representation. */
  readonly folders: ReadonlyArray<string>;
  // Raw stored value for the active workspace representation (draft / modal
  // / seeded / global) - membership-unvalidated. Callers resolve the
  // EFFECTIVE primary via `resolvePrimaryPath(folders, primaryPath)`, the
  // single resolver every consumer (rows, chip, launch) shares.
  readonly primaryPath: string | null;
  /** Membership-validated primary folder for launch consumers. */
  readonly primaryWorkspacePath: string | null;
  readonly addResolvedFolders: (
    folders: ReadonlyArray<WorkspaceFolderInfo>,
  ) => void;
  readonly removeFolder: (folderPath: string) => PrimaryRemovalTransition;
  readonly setPrimaryFolder: (folderPath: string) => void;
  readonly seedEntry: (entry: WorktreeFolderIntent) => void;
  readonly stageEntry: (entry: WorktreeFolderIntent) => boolean;
}

/**
 * The single mutation/read seam for every not-yet-created picker's workspace
 * representation (landing draft / new-conversation modal / seeded fork /
 * global), routing each action to the store(s) that own the active
 * representation. Lives in its own module (not `host-workspace-selector.tsx`)
 * so hook-level wiring tests can `renderHook` it directly - it has no
 * host/React-context dependencies of its own (zustand stores only; the
 * caller resolves and passes `hostId`, the host whose per-host folder bucket
 * the "global" representation reads and writes).
 */
export function useHomeWorkspaceSource(
  stagingKey: WorktreeStagingKey,
  workspaceSeed: LandingDraftWorkspaceSnapshot | null,
  hostId: string | null,
  onSeededWorkspaceEdit:
    | ((snapshot: LandingDraftWorkspaceSnapshot) => void)
    | null
    | undefined,
): HomeWorkspaceSource {
  const draftId = stagingKey.surface === "landing" ? stagingKey.draftId : null;
  const modalEpicId =
    stagingKey.surface === "new-conversation" ? stagingKey.epicId : null;
  const draftWorkspace = useLandingDraftStore(
    useShallow((state) => {
      if (draftId === null) return null;
      return (
        state.drafts.find((draft) => draft.id === draftId)?.workspace ?? null
      );
    }),
  );
  const modalWorkspace = useNewConversationModalStore(
    useShallow((state) => {
      if (modalEpicId === null) return null;
      return state.draftPatchesByEpicId[modalEpicId]?.workspace ?? null;
    }),
  );
  // The staging copy is the signed-in account's: the account edge rebinds it
  // in the same turn as a sign-in, switch or sign-out. The picker shows and
  // writes that copy, which is exactly what Send reads.
  const boundBucket = useWorktreeIntentStagingStore(
    () => useWorktreeIntentStagingStore.persist.getOptions().name,
  );
  const stagingKeyId = worktreeStagingKeyString(stagingKey);
  const capturedIntent = useWorktreeIntentStagingStore(
    (state) => state.intentByKey[stagingKeyId] ?? null,
  );
  const stageStoreEntry = useWorktreeIntentStagingStore(
    (state) => state.stageEntry,
  );
  const unstageStoreEntry = useWorktreeIntentStagingStore(
    (state) => state.unstageEntry,
  );
  const restampStagedPrimary = useWorktreeIntentStagingStore(
    (state) => state.restampPrimary,
  );
  const addGlobalResolvedFolders = useWorkspaceFoldersStore(
    (state) => state.addResolvedFolders,
  );
  const removeGlobalFolder = useWorkspaceFoldersStore(
    (state) => state.removeFolder,
  );
  const setGlobalPrimaryFolder = useWorkspaceFoldersStore(
    (state) => state.setPrimaryFolder,
  );
  const globalPrimaryPath = useWorkspaceFoldersStore(
    (state) => selectWorkspaceFoldersBucket(state, hostId).primaryPath,
  );
  const globalFolders = useWorkspaceFoldersStore(
    (state) => selectWorkspaceFoldersBucket(state, hostId).folders,
  );
  const globalFolderInfoByPath = useWorkspaceFoldersStore(
    (state) => selectWorkspaceFoldersBucket(state, hostId).folderInfoByPath,
  );
  const {
    addDraftResolvedFolders,
    removeDraftFolder,
    setDraftWorkspacePrimary,
  } = useLandingDraftStore(
    useShallow((state) => ({
      addDraftResolvedFolders: state.addDraftResolvedFolders,
      removeDraftFolder: state.removeDraftFolder,
      setDraftWorkspacePrimary: state.setDraftWorkspacePrimary,
    })),
  );
  const { addModalResolvedFolders, removeModalFolder, setModalPrimaryFolder } =
    useNewConversationModalStore(
      useShallow((state) => ({
        addModalResolvedFolders: state.addResolvedFolders,
        removeModalFolder: state.removeFolder,
        setModalPrimaryFolder: state.setPrimaryFolder,
      })),
    );
  const [seededWorkspaceState, setSeededWorkspaceState] = useState<{
    readonly seed: LandingDraftWorkspaceSnapshot | null;
    readonly workspace: LandingDraftWorkspaceSnapshot | null;
  }>(() => ({ seed: workspaceSeed, workspace: workspaceSeed }));
  if (seededWorkspaceState.seed !== workspaceSeed) {
    setSeededWorkspaceState({
      seed: workspaceSeed,
      workspace: workspaceSeed,
    });
  }
  const seededWorkspace =
    seededWorkspaceState.seed === workspaceSeed
      ? seededWorkspaceState.workspace
      : workspaceSeed;
  const seededWorkspaceRef = useRef<{
    readonly hostId: string | null;
    readonly seed: LandingDraftWorkspaceSnapshot | null;
    readonly workspace: LandingDraftWorkspaceSnapshot | null;
  }>({ hostId, seed: workspaceSeed, workspace: seededWorkspace });
  const onSeededWorkspaceEditRef = useRef(onSeededWorkspaceEdit);
  useLayoutEffect(() => {
    seededWorkspaceRef.current = {
      hostId,
      seed: workspaceSeed,
      workspace: seededWorkspace,
    };
    onSeededWorkspaceEditRef.current = onSeededWorkspaceEdit;
  }, [hostId, onSeededWorkspaceEdit, seededWorkspace, workspaceSeed]);
  const source = modalWorkspace ?? draftWorkspace ?? seededWorkspace;
  const activeDraftId = draftWorkspace === null ? null : draftId;
  const modalSeedWorkspace = useMemo(
    () => workspaceSeed ?? emptyLandingDraftWorkspaceSnapshot(),
    [workspaceSeed],
  );
  const usingSeededWorkspace =
    modalEpicId === null && draftWorkspace === null && seededWorkspace !== null;
  // `source` already carries `primaryPath` for every representation except
  // the implicit "no draft, no modal, no seed" case, where the picker reads
  // the global store directly (mirrors `useResolvedWorkspaceFolders`'s own
  // `source === null` fallback) - so the raw primary must fall back the same
  // way, or the two would disagree about which folder is primary.
  const primaryPath = source !== null ? source.primaryPath : globalPrimaryPath;
  const folders = source !== null ? source.folders : globalFolders;
  // A restored folder keeps the lifetime it started with even when clearing
  // the staged slot reruns the seeding effect. Newly added folders get fresh
  // lifetimes while the same workspace remains mounted.
  const [folderSeeds, setFolderSeeds] = useState(() => ({
    folders,
    lifetimes: new Map(
      folders.map((path) => [path, captureRestoredFolderSeedLifetime()]),
    ),
  }));
  let seedLifetimes = folderSeeds.lifetimes;
  if (folderSeeds.folders !== folders) {
    seedLifetimes = new Map(
      folders.map((path) => [
        path,
        folderSeeds.lifetimes.get(path) ?? captureRestoredFolderSeedLifetime(),
      ]),
    );
    setFolderSeeds({ folders, lifetimes: seedLifetimes });
  }
  const primaryWorkspacePath = resolvePrimaryPath(folders, primaryPath);
  const sourceFolderInfoByPath =
    source !== null ? source.folderInfoByPath : globalFolderInfoByPath;
  // Mirror the seeded workspace into an externally-readable slot so a
  // seeded picker's submit handler (outside this hook/component tree) can
  // read the LIVE folders + primary at launch, instead of only the static
  // `workspaceSeed` prop it was opened with. See `seeded-workspace-snapshot-
  // store.ts` for why this external sync is needed (a true external-store
  // sync, not derivable render-time state).
  useEffect(() => {
    // `usingSeededWorkspace` implies `seededWorkspace !== null` (it is one
    // of its conjuncts), so this one guard covers both.
    if (!usingSeededWorkspace) return;
    useSeededWorkspaceSnapshotStore
      .getState()
      .setSnapshot(stagingKey, seededWorkspace);
  }, [usingSeededWorkspace, seededWorkspace, stagingKey]);
  return useMemo<HomeWorkspaceSource>(() => {
    // Check live state too: a child callback can run before the owner change
    // has reached React, or after an async picker has returned.
    // A callback from before a rebind (an async picker returning after a
    // switch) belongs to the copy it was rendered for, not the new one.
    const mayStage = (): boolean =>
      useWorktreeIntentStagingStore.persist.getOptions().name === boundBucket;
    const canEdit = (): boolean =>
      mayStage() &&
      (!usingSeededWorkspace || seededWorkspaceRef.current.hostId === hostId);
    const readLiveSeededWorkspace = (): LandingDraftWorkspaceSnapshot => {
      const current = seededWorkspaceRef.current.workspace ?? workspaceSeed;
      return current ?? emptyLandingDraftWorkspaceSnapshot();
    };
    const commitSeededWorkspace = (
      next: LandingDraftWorkspaceSnapshot,
    ): void => {
      if (seededWorkspaceRef.current.hostId !== hostId) return;
      const liveSeed = seededWorkspaceRef.current.seed;
      seededWorkspaceRef.current = { hostId, seed: liveSeed, workspace: next };
      setSeededWorkspaceState({ seed: liveSeed, workspace: next });
      onSeededWorkspaceEditRef.current?.(next);
    };
    return {
      source,
      capturedIntent,
      folders,
      primaryPath,
      primaryWorkspacePath,
      addResolvedFolders: (folders) => {
        if (!canEdit()) return;
        // The 50-folder cap can evict a SECONDARY folder as a side effect of
        // an add; an evicted folder disappears from rows/persistence but its
        // staged intent entry (if any) would otherwise survive and still
        // reach launch. Cleanup must follow the ACTIVE representation's
        // eviction set: the global cache and an active draft can legitimately
        // diverge, so a cache-only eviction must not erase surviving draft
        // branch/scripts state.
        if (modalEpicId !== null) {
          const evicted = addModalResolvedFolders(
            modalEpicId,
            modalSeedWorkspace,
            folders,
          );
          for (const path of evicted) unstageStoreEntry(stagingKey, path);
          return;
        }
        if (!usingSeededWorkspace) {
          const evicted = addGlobalResolvedFolders(hostId, folders);
          if (activeDraftId === null) {
            for (const path of evicted) unstageStoreEntry(stagingKey, path);
          }
        }
        if (activeDraftId !== null) {
          const evicted = addDraftResolvedFolders(activeDraftId, folders);
          for (const path of evicted) unstageStoreEntry(stagingKey, path);
        }
        if (usingSeededWorkspace) {
          const beforeWorkspace = readLiveSeededWorkspace();
          const afterWorkspace = mergeLandingDraftWorkspaceFolders(
            beforeWorkspace,
            folders,
          );
          const afterSet = new Set(afterWorkspace.folders);
          const evicted = beforeWorkspace.folders.filter(
            (path) => !afterSet.has(path),
          );
          commitSeededWorkspace(afterWorkspace);
          for (const path of evicted) unstageStoreEntry(stagingKey, path);
        }
      },
      removeFolder: (folderPath) => {
        if (!canEdit()) {
          return { primaryChanged: false, newPrimaryName: null };
        }
        const liveSeeded = usingSeededWorkspace
          ? readLiveSeededWorkspace()
          : null;
        const beforeFolders =
          liveSeeded?.folders ?? source?.folders ?? globalFolders;
        const beforePrimaryPath =
          liveSeeded !== null ? liveSeeded.primaryPath : primaryPath;
        const beforePrimary = resolvePrimaryPath(
          beforeFolders,
          beforePrimaryPath,
        );
        unstageStoreEntry(stagingKey, folderPath);
        if (modalEpicId !== null) {
          removeModalFolder(modalEpicId, modalSeedWorkspace, folderPath);
        } else {
          if (!usingSeededWorkspace) {
            removeGlobalFolder(hostId, folderPath);
          }
          if (activeDraftId !== null) {
            removeDraftFolder(activeDraftId, folderPath);
          }
          if (liveSeeded !== null) {
            commitSeededWorkspace(
              removeLandingDraftWorkspaceFolder(liveSeeded, folderPath),
            );
          }
        }
        const afterFolders = beforeFolders.filter(
          (path) => path !== folderPath,
        );
        const afterPrimary = resolvePrimaryPath(
          afterFolders,
          beforePrimaryPath,
        );
        const primaryChanged =
          beforePrimary === folderPath &&
          afterPrimary !== null &&
          afterPrimary !== beforePrimary;
        return {
          primaryChanged,
          newPrimaryName: primaryRemovalNewName(
            primaryChanged,
            afterPrimary,
            liveSeeded?.folderInfoByPath ?? sourceFolderInfoByPath,
          ),
        };
      },
      setPrimaryFolder: (folderPath) => {
        if (!canEdit()) return;
        // Suppress only the duplicate EVENT on a same-primary re-selection;
        // the state writes below must still run so a staged worktree intent's
        // stale isPrimary bit is restamped before launch consumers read it.
        if (folderPath !== primaryPath) {
          Analytics.getInstance().track(
            AnalyticsEvent.WorkspacePrimaryChanged,
            { source: "direct_ui" },
          );
        }
        if (modalEpicId !== null) {
          setModalPrimaryFolder(modalEpicId, modalSeedWorkspace, folderPath);
        } else {
          if (!usingSeededWorkspace) {
            setGlobalPrimaryFolder(hostId, folderPath);
          }
          if (activeDraftId !== null) {
            setDraftWorkspacePrimary(activeDraftId, folderPath);
          }
          if (usingSeededWorkspace) {
            commitSeededWorkspace(
              setLandingDraftWorkspacePrimary(
                readLiveSeededWorkspace(),
                folderPath,
              ),
            );
          }
        }
        // Restamp staged intent entries in place (never remove/unstage) so a
        // switch never leaves a stale `isPrimary` bit for another consumer
        // to read before the next launch-boundary canonicalization. Applied
        // to the slot as it is then, so a sibling's newer branch survives.
        restampStagedPrimary(stagingKey, folderPath);
      },
      seedEntry: (entry) => {
        const lifetime: AccountWriteLifetime | undefined = seedLifetimes.get(
          entry.workspacePath,
        );
        if (lifetime === undefined) return;
        applyWorktreeStagingWrite(lifetime, (staging) => {
          staging.stageEntry(stagingKey, entry);
        });
      },
      stageEntry: (entry) => {
        if (!mayStage()) return false;
        stageStoreEntry(stagingKey, entry);
        return true;
      },
    };
  }, [
    activeDraftId,
    boundBucket,
    addDraftResolvedFolders,
    addGlobalResolvedFolders,
    addModalResolvedFolders,
    capturedIntent,
    folders,
    globalFolders,
    hostId,
    modalEpicId,
    modalSeedWorkspace,
    primaryPath,
    primaryWorkspacePath,
    removeDraftFolder,
    removeGlobalFolder,
    removeModalFolder,
    seedLifetimes,
    setDraftWorkspacePrimary,
    setGlobalPrimaryFolder,
    setModalPrimaryFolder,
    restampStagedPrimary,
    sourceFolderInfoByPath,
    usingSeededWorkspace,
    source,
    stageStoreEntry,
    stagingKey,
    unstageStoreEntry,
    workspaceSeed,
  ]);
}

// The narrated reassignment name for `removeFolder`'s
// `PrimaryRemovalTransition` - `null` unless removal actually demoted-and-
// reassigned primary to a different remaining folder.
function primaryRemovalNewName(
  primaryChanged: boolean,
  afterPrimary: string | null,
  folderInfoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
): string | null {
  if (!primaryChanged || afterPrimary === null) return null;
  return Object.hasOwn(folderInfoByPath, afterPrimary)
    ? folderInfoByPath[afterPrimary].name
    : workspaceFolderName(afterPrimary);
}
