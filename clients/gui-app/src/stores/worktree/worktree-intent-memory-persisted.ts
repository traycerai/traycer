import {
  worktreeFolderIntentReferencesRemoved,
  type RemovedWorktreeRefs,
} from "@/lib/worktree/removed-worktree-refs";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { type PersistMigration } from "@/lib/persist/migrate-on-read";
import {
  worktreeFolderIntentSchema,
  worktreeIntentSchema,
  type WorktreeFolderIntent,
  type WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import { cappedByUpdatedAt } from "@/lib/bounded-record";

/**
 * Remembered worktree defaults, persisted to localStorage, bucketed by the
 * signed-in user's email and then by HOST - the memory model used by
 * `composer-run-settings-store`. Two tiers, both client-local and never the
 * cloud-synced Chat Y.Doc (intent carries local paths, and the host binding
 * (SQLite) owns an existing chat):
 *
 *  - `folderIntentByPath` - the per-folder last choice, keyed by `workspacePath`
 *    and written the moment a selection is made (so a mid-setup reload before
 *    send restores it). Seeds a freshly-added folder when neither the live
 *    binding nor per-epic memory covers it; if the remembered choice no longer
 *    matches disk (branch / worktree gone), the seeder falls back to a new
 *    worktree off the working tree. LRU-capped by `updatedAt`.
 *  - `epicIntentByEpicId` - per-epic full intent, so reopening an epic restores
 *    the exact branches the user last chose. LRU-capped by `updatedAt`.
 *
 * BOTH tiers are HOST-LOCAL, so both live under `byHost`. A `workspacePath` is
 * a bare local path that names a different directory on two machines; an
 * epic's conversations can be spread across hosts, so one flat entry per epic
 * is whichever host wrote last; and a branch only exists in the clone that has
 * it. Nesting also keeps each cap meaning "how much ONE host remembers" - a
 * flat map keyed by a (path, host) pair would divide the budget by the number
 * of hosts, so merely enrolling a second host would start evicting the first
 * host's memory.
 */
export const WORKTREE_INTENT_MEMORY_EPIC_CAP = 200;

export const WORKTREE_INTENT_MEMORY_FOLDER_CAP = 200;

export interface WorktreeEpicIntentEntry {
  readonly intent: WorktreeIntent;
  readonly updatedAt: number;
}

export interface WorktreeFolderIntentEntry {
  readonly intent: WorktreeFolderIntent;
  readonly updatedAt: number;
}

/** One host's remembered defaults. Both tiers are capped within the bucket. */
export interface WorktreeIntentMemoryHostBucket {
  readonly folderIntentByPath: Readonly<
    Record<string, WorktreeFolderIntentEntry>
  >;
  readonly epicIntentByEpicId: Readonly<
    Record<string, WorktreeEpicIntentEntry>
  >;
}

export const WORKTREE_INTENT_MIGRATION = {
  version: 2,
  migrate: (persisted: unknown) =>
    migrateWorktreeIntentMemoryPersistedState(persisted),
} satisfies PersistMigration;

interface WorktreeIntentMemoryPersistedState {
  readonly byHost: Readonly<Record<string, WorktreeIntentMemoryHostBucket>>;
  readonly legacyFolderIntentByPath: Readonly<
    Record<string, WorktreeFolderIntentEntry>
  >;
  readonly legacyEpicIntentByEpicId: Readonly<
    Record<string, WorktreeEpicIntentEntry>
  >;
}

/**
 * v1 -> v2 migration. v1 stored one flat `folderIntentByPath` +
 * `epicIntentByEpicId` with no host coordinate, so a path that exists on two
 * machines shared one remembered choice and a sweep on either host purged
 * both. v2 nests both tiers under `byHost` and freezes the v1 data as the
 * read-only legacy fallback (a migration cannot know which host it belonged
 * to, and dropping it would silently forget every remembered default on the
 * single-host installs that are the overwhelming majority).
 */
export function migrateWorktreeIntentMemoryPersistedState(
  persisted: unknown,
): WorktreeIntentMemoryPersistedState {
  if (!isRecord(persisted)) {
    return {
      byHost: {},
      legacyFolderIntentByPath: {},
      legacyEpicIntentByEpicId: {},
    };
  }
  return {
    byHost: {},
    legacyFolderIntentByPath: cappedByUpdatedAt(
      parseFolderIntentEntries(persisted.folderIntentByPath),
      WORKTREE_INTENT_MEMORY_FOLDER_CAP,
    ),
    legacyEpicIntentByEpicId: cappedByUpdatedAt(
      parseEpicIntentEntries(persisted.epicIntentByEpicId),
      WORKTREE_INTENT_MEMORY_EPIC_CAP,
    ),
  };
}

export function parseFolderIntentEntries(
  value: unknown,
): Record<string, WorktreeFolderIntentEntry> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([workspacePath, raw]) => {
      if (!isRecord(raw)) return [];
      const updatedAt = parseUpdatedAt(raw.updatedAt);
      if (updatedAt === null) return [];
      const parsed = worktreeFolderIntentSchema.safeParse(raw.intent);
      // The key is the lookup path and the intent carries its own - a row
      // where they disagree would seed one folder from another folder's
      // choice, so drop it rather than trust either side.
      if (!parsed.success || parsed.data.workspacePath !== workspacePath) {
        return [];
      }
      return [[workspacePath, { intent: parsed.data, updatedAt }]];
    }),
  );
}

export function parseEpicIntentEntries(
  value: unknown,
): Record<string, WorktreeEpicIntentEntry> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([epicId, raw]) => {
      if (!isRecord(raw)) return [];
      const updatedAt = parseUpdatedAt(raw.updatedAt);
      if (updatedAt === null) return [];
      const parsed = worktreeIntentSchema.safeParse(raw.intent);
      // An entry-less intent remembers nothing, and the purge already deletes
      // an epic once its last entry goes - so it never round-trips as state.
      if (!parsed.success || parsed.data.entries.length === 0) return [];
      return [[epicId, { intent: parsed.data, updatedAt }]];
    }),
  );
}

function parseUpdatedAt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function purgeFolderIntents(
  entries: Readonly<Record<string, WorktreeFolderIntentEntry>>,
  removed: RemovedWorktreeRefs,
): Readonly<Record<string, WorktreeFolderIntentEntry>> {
  const kept = Object.entries(entries).filter(
    ([, entry]) =>
      !worktreeFolderIntentReferencesRemoved(entry.intent, removed),
  );
  return kept.length === Object.keys(entries).length
    ? entries
    : Object.fromEntries(kept);
}

function purgeEpicIntents(
  entries: Readonly<Record<string, WorktreeEpicIntentEntry>>,
  removed: RemovedWorktreeRefs,
): Readonly<Record<string, WorktreeEpicIntentEntry>> {
  let changed = false;
  const next: Record<string, WorktreeEpicIntentEntry> = {};
  for (const [epicId, entry] of Object.entries(entries)) {
    const surviving = entry.intent.entries.filter(
      (folder) => !worktreeFolderIntentReferencesRemoved(folder, removed),
    );
    if (surviving.length === entry.intent.entries.length) {
      next[epicId] = entry;
      continue;
    }
    changed = true;
    if (surviving.length === 0) continue;
    next[epicId] = {
      intent: { entries: surviving },
      updatedAt: entry.updatedAt,
    };
  }
  return changed ? next : entries;
}

export function purgeBucket(
  bucket: WorktreeIntentMemoryHostBucket,
  removed: RemovedWorktreeRefs,
): WorktreeIntentMemoryHostBucket {
  const folderIntentByPath = purgeFolderIntents(
    bucket.folderIntentByPath,
    removed,
  );
  const epicIntentByEpicId = purgeEpicIntents(
    bucket.epicIntentByEpicId,
    removed,
  );
  if (
    folderIntentByPath === bucket.folderIntentByPath &&
    epicIntentByEpicId === bucket.epicIntentByEpicId
  ) {
    return bucket;
  }
  return { folderIntentByPath, epicIntentByEpicId };
}

// Scripts are an Environment concern (the setup/teardown dialog + per-repo
// `environment.json`), not part of a remembered worktree default - strip them so
// re-seeding a folder never silently re-applies a stale override.
export function folderIntentForMemory(
  intent: WorktreeFolderIntent,
): WorktreeFolderIntent {
  if (intent.kind === "worktree") {
    return { ...intent, scripts: null };
  }
  return { ...intent };
}

// Per-epic memory strips the worktree `scripts` override per entry for the same
// reason `setFolderIntent` does (see `folderIntentForMemory`): a remembered
// default must never silently re-apply a stale setup/teardown override when the
// epic is reopened and a new worktree is created.
export function copyWorktreeIntent(intent: WorktreeIntent): WorktreeIntent {
  return {
    entries: intent.entries.map((entry) => folderIntentForMemory(entry)),
  };
}
