import { isRecord } from "@/lib/editor/prosemirror-json";
import type { TaskRepoIdentifier } from "@traycer/protocol/host/epic/unary-schemas";
import {
  resolvePrimaryPath,
  trimFoldersPreservingPrimary,
} from "@/lib/worktree/resolve-primary-path";
import {
  MAX_FOLDERS,
  normalizeBucket,
  parsePersistedFolderInfoByPath,
  parsePersistedFolders,
  parsePersistedPrimaryPath,
  type WorkspaceFolderInfo,
  type WorkspaceFoldersHostBucket,
} from "./workspace-folders-persisted";

/**
 * The workspace folder edits, applied by the store to its own copy and by
 * main to the live record. The folders, their metadata and the primary of a
 * bucket always come from one application, so a bucket never holds one
 * window's folder list with another's metadata.
 */
export type WorkspaceFoldersByHost = Readonly<
  Record<string, WorkspaceFoldersHostBucket>
>;

export const EMPTY_WORKSPACE_FOLDERS_BUCKET: WorkspaceFoldersHostBucket = {
  folders: [],
  folderInfoByPath: {},
  primaryPath: null,
};

export function workspaceFoldersBucket(
  byHost: WorkspaceFoldersByHost,
  hostId: string,
): WorkspaceFoldersHostBucket {
  return Object.hasOwn(byHost, hostId)
    ? byHost[hostId]
    : EMPTY_WORKSPACE_FOLDERS_BUCKET;
}

function withBucket(
  byHost: WorkspaceFoldersByHost,
  hostId: string,
  bucket: WorkspaceFoldersHostBucket,
): WorkspaceFoldersByHost {
  return { ...byHost, [hostId]: bucket };
}

/**
 * Add `folders` to `hostId`'s bucket, refreshing the metadata of a folder it
 * already holds. Only rows stamped with `hostId` are taken. Over the cap, the
 * oldest secondary folders go first and the primary stays.
 */
export function addWorkspaceFolders(
  byHost: WorkspaceFoldersByHost,
  hostId: string,
  folders: ReadonlyArray<WorkspaceFolderInfo>,
): WorkspaceFoldersByHost {
  const bucket = workspaceFoldersBucket(byHost, hostId);
  const next = mergeWorkspaceFolderInfo(
    bucket,
    folders.filter((folder) => folder.hostId === hostId),
  );
  return next === bucket ? byHost : withBucket(byHost, hostId, next);
}

export function removeWorkspaceFolder(
  byHost: WorkspaceFoldersByHost,
  hostId: string,
  folderPath: string,
): WorkspaceFoldersByHost {
  const bucket = workspaceFoldersBucket(byHost, hostId);
  if (!bucket.folders.includes(folderPath)) return byHost;
  const folderInfoByPath = { ...bucket.folderInfoByPath };
  delete folderInfoByPath[folderPath];
  const folders = bucket.folders.filter((folder) => folder !== folderPath);
  return withBucket(byHost, hostId, {
    folders,
    folderInfoByPath,
    // The first remaining folder when the removed one was the primary.
    primaryPath: resolvePrimaryPath(folders, bucket.primaryPath),
  });
}

export function setPrimaryWorkspaceFolder(
  byHost: WorkspaceFoldersByHost,
  hostId: string,
  folderPath: string,
): WorkspaceFoldersByHost {
  const bucket = workspaceFoldersBucket(byHost, hostId);
  if (!bucket.folders.includes(folderPath)) return byHost;
  if (bucket.primaryPath === folderPath) return byHost;
  return withBucket(byHost, hostId, { ...bucket, primaryPath: folderPath });
}

/**
 * Every bucket validated from raw JSON: a bucket keeps only rows stamped with
 * its own host, so a corrupt payload cannot surface one host's local paths
 * under another.
 */
export function parsePersistedByHost(value: unknown): WorkspaceFoldersByHost {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([hostId, rawBucket]) => {
      if (!isRecord(rawBucket)) return [];
      // Filtering the metadata before parsing `folders` also drops the
      // ghost paths, since a path survives only while it resolves metadata.
      const bucketFolderInfoByPath = Object.fromEntries(
        Object.entries(
          parsePersistedFolderInfoByPath(rawBucket.folderInfoByPath),
        ).filter(([, info]) => info.hostId === hostId),
      );
      const folders = parsePersistedFolders(
        rawBucket.folders,
        bucketFolderInfoByPath,
      );
      if (folders.length === 0) return [];
      return [
        [
          hostId,
          normalizeBucket(
            folders,
            bucketFolderInfoByPath,
            parsePersistedPrimaryPath(rawBucket.primaryPath),
          ),
        ],
      ];
    }),
  );
}

function mergeWorkspaceFolderInfo(
  bucket: WorkspaceFoldersHostBucket,
  folders: ReadonlyArray<WorkspaceFolderInfo>,
): WorkspaceFoldersHostBucket {
  const trimmed = folders.flatMap((folder) => {
    const path = folder.path.trim();
    return path.length > 0
      ? [
          {
            path,
            name: folder.name,
            repoIdentifier: folder.repoIdentifier,
            hostId: folder.hostId,
          },
        ]
      : [];
  });
  if (trimmed.length === 0) return bucket;

  const accumulator: MergeAccumulator = {
    folders: [...bucket.folders],
    infoByPath: { ...bucket.folderInfoByPath },
    changed: false,
  };
  for (const folder of trimmed) {
    mergeOneFolder(accumulator, folder);
  }
  if (!accumulator.changed) return bucket;
  // Cap eviction must never silently move primary: trim the oldest
  // SECONDARY folders first, keeping the resolved primary's slot intact even
  // when it sits at the front.
  const nextFolders = trimFoldersPreservingPrimary(
    accumulator.folders,
    bucket.primaryPath,
    MAX_FOLDERS,
  );
  const nextFolderSet = new Set(nextFolders);
  const nextInfoByPath = Object.fromEntries(
    Object.entries(accumulator.infoByPath).filter(([path]) =>
      nextFolderSet.has(path),
    ),
  );
  return {
    folders: nextFolders,
    folderInfoByPath: nextInfoByPath,
    // Only stamps a primary when none was resolvable before; an existing
    // valid primary is never disturbed by an add.
    primaryPath: resolvePrimaryPath(nextFolders, bucket.primaryPath),
  };
}

interface MergeAccumulator {
  folders: string[];
  infoByPath: Record<string, WorkspaceFolderInfo>;
  changed: boolean;
}

function mergeOneFolder(
  acc: MergeAccumulator,
  folder: WorkspaceFolderInfo,
): void {
  // Path is the identity - two clones of the same repo at different
  // paths coexist as separate entries.
  if (!acc.folders.includes(folder.path)) {
    acc.folders.push(folder.path);
    acc.changed = true;
  }
  const existing = Object.hasOwn(acc.infoByPath, folder.path)
    ? acc.infoByPath[folder.path]
    : null;
  if (
    existing === null ||
    !sameRepoIdentifier(existing.repoIdentifier, folder.repoIdentifier) ||
    existing.name !== folder.name ||
    existing.hostId !== folder.hostId
  ) {
    acc.infoByPath[folder.path] = folder;
    acc.changed = true;
  }
}

function sameRepoIdentifier(
  a: TaskRepoIdentifier | null,
  b: TaskRepoIdentifier | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.owner === b.owner && a.repo === b.repo;
}
