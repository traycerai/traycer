import { isRecord } from "@/lib/editor/prosemirror-json";
import { type PersistMigration } from "@/lib/persist/migrate-on-read";
import type { TaskRepoIdentifier } from "@traycer/protocol/host/epic/unary-schemas";
import {
  resolvePrimaryPath,
  trimFoldersPreservingPrimary,
} from "@/lib/worktree/resolve-primary-path";

export interface WorkspaceFolderInfo {
  readonly path: string;
  readonly name: string;
  readonly repoIdentifier: TaskRepoIdentifier | null;
  /**
   * Host that prepared/opened this folder. Required for non-git (local-only)
   * paths so Project-scope MCP does not send Host A's scratch path to Host B.
   * Null only for legacy persisted rows that predate host stamping (v2
   * migration drops those - they cannot be attributed to a bucket).
   */
  readonly hostId: string | null;
}

/**
 * One host's workspace selection. Folder paths are host-local (the SAME
 * string can name different directories on two machines), so the selection
 * list, its metadata, and the primary choice are all bucketed by host -
 * switching hosts restores that host's last selection instead of leaking
 * another machine's paths.
 */
export interface WorkspaceFoldersHostBucket {
  readonly folders: ReadonlyArray<string>;
  readonly folderInfoByPath: Readonly<Record<string, WorkspaceFolderInfo>>;
  readonly primaryPath: string | null;
}

export const MAX_FOLDERS = 50;

// v1 -> v2: the flat selection is partitioned into per-host buckets by each
// row's existing `hostId` stamp; null-stamped rows (pre-stamping legacy) are
// dropped - they cannot be attributed to a host, and keeping them in every
// bucket would recreate the cross-host leak this migration exists to fix.
export const WORKSPACE_FOLDERS_MIGRATION = {
  version: 2,
  migrate: (persisted: unknown) =>
    migrateWorkspaceFoldersPersistedState(persisted),
} satisfies PersistMigration;

interface MigratedWorkspaceFoldersPersistedState {
  readonly byHost: Readonly<Record<string, WorkspaceFoldersHostBucket>>;
}

export function migrateWorkspaceFoldersPersistedState(
  persisted: unknown,
): MigratedWorkspaceFoldersPersistedState {
  if (!isRecord(persisted)) return { byHost: {} };
  // Metadata is parsed FIRST, independent of the raw `folders` array, then
  // `folders` is filtered down to paths that actually resolved valid
  // metadata (mirrors `landing-draft-store.ts`'s parse order). Reversing
  // this order lets a "ghost" path (present in `folders`, no/corrupt
  // metadata) survive migration and even resolve as primary.
  const folderInfoByPath = parsePersistedFolderInfoByPath(
    persisted.folderInfoByPath,
  );
  const orderedFolders = parsePersistedFolders(
    persisted.folders,
    folderInfoByPath,
  );
  const flatPrimaryPath = parsePersistedPrimaryPath(persisted.primaryPath);
  const partitioned: Record<
    string,
    { folders: string[]; folderInfoByPath: Record<string, WorkspaceFolderInfo> }
  > = {};
  for (const path of orderedFolders) {
    const info = folderInfoByPath[path];
    if (info.hostId === null) continue;
    const bucket = (partitioned[info.hostId] ??= {
      folders: [],
      folderInfoByPath: {},
    });
    bucket.folders.push(path);
    bucket.folderInfoByPath[path] = info;
  }
  const byHost = Object.fromEntries(
    Object.entries(partitioned).map(([hostId, bucket]) => [
      hostId,
      // The v1 primary belongs to whichever bucket contains its path; every
      // other bucket resolves its own first folder, matching the pre-split
      // "absent primary" behavior.
      normalizeBucket(
        bucket.folders,
        bucket.folderInfoByPath,
        bucket.folders.includes(flatPrimaryPath ?? "") ? flatPrimaryPath : null,
      ),
    ]),
  );
  return { byHost };
}

// Validate + cap one raw bucket into the canonical shape. Shared by the v2
// `merge` validation and the v1 migration so both apply the identical cap
// and primary-resolution rules.
export function normalizeBucket(
  validatedFolders: ReadonlyArray<string>,
  folderInfoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
  primaryPath: string | null,
): WorkspaceFoldersHostBucket {
  // Reapply the cap on rehydration too - a manually-edited or otherwise
  // oversized persisted payload must not bypass it.
  const folders = trimFoldersPreservingPrimary(
    validatedFolders,
    primaryPath,
    MAX_FOLDERS,
  );
  const folderSet = new Set(folders);
  const finalInfoByPath = Object.fromEntries(
    Object.entries(folderInfoByPath).filter(([path]) => folderSet.has(path)),
  );
  return {
    folders,
    folderInfoByPath: finalInfoByPath,
    primaryPath: resolvePrimaryPath(folders, primaryPath),
  };
}

export function parsePersistedPrimaryPath(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function parsePersistedFolders(
  value: unknown,
  folderInfoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((entry) => {
    if (typeof entry !== "string") return [];
    if (!Object.hasOwn(folderInfoByPath, entry)) return [];
    if (seen.has(entry)) return [];
    seen.add(entry);
    return [entry];
  });
}

export function parsePersistedFolderInfoByPath(
  value: unknown,
): Readonly<Record<string, WorkspaceFolderInfo>> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([path, entry]) => {
      const parsed = parsePersistedFolderInfo(entry, path);
      return parsed === null ? [] : [[path, parsed]];
    }),
  );
}

function parsePersistedFolderInfo(
  value: unknown,
  expectedPath: string,
): WorkspaceFolderInfo | null {
  if (!isRecord(value)) return null;
  if (typeof value.path !== "string" || typeof value.name !== "string") {
    return null;
  }
  if (value.path !== expectedPath) return null;
  return {
    path: value.path,
    name: value.name,
    repoIdentifier: parsePersistedRepoIdentifier(value.repoIdentifier),
    hostId: typeof value.hostId === "string" ? value.hostId : null,
  };
}

function parsePersistedRepoIdentifier(
  value: unknown,
): TaskRepoIdentifier | null {
  if (!isRecord(value)) return null;
  if (typeof value.owner !== "string" || typeof value.repo !== "string") {
    return null;
  }
  return { owner: value.owner, repo: value.repo };
}
