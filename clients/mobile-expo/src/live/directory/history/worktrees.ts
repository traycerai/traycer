import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import { keepItems } from "../keep-items";
import { createPlane, perHome, type Readable } from "../plane";
import { call, messageOf } from "../rpc";

/** The reference's window for a listing no change stream covers. */
const STALE_MS = 60_000;
/** The computer looks up branches and pull requests for this many at a time. */
const LOOKUP_LIMIT = 8;

const LISTING = {
  includeActivity: false,
  activityPaths: null,
  cursor: null,
  limit: null,
  forceRefresh: false,
};

export interface TaskWorktrees {
  /** Every worktree on this computer, with its pull request once looked up. */
  readonly rows: readonly WorktreeHostEntryV12[];
  /** The worktrees each task owns. */
  readonly byTask: ReadonlyMap<string, readonly WorktreeHostEntryV12[]>;
  /** Why the last listing failed. The rows already held stay. */
  readonly error: string | null;
}

interface WorktreePlane extends Readable<TaskWorktrees> {
  /** Looks up the worktrees of these tasks that have not been. */
  lookUp(taskIds: ReadonlySet<string>): void;
  /** Looks up every worktree not looked up lately. */
  lookUpAll(signal: AbortSignal): Promise<void>;
}

const NONE: TaskWorktrees = { rows: [], byTask: new Map(), error: null };

function ownersOf(row: WorktreeHostEntryV12): ReadonlySet<string> {
  return new Set(row.owners.map((owner) => owner.epicId));
}

function byTask(
  rows: readonly WorktreeHostEntryV12[],
  last: TaskWorktrees["byTask"],
): TaskWorktrees["byTask"] {
  const tasks = new Map<string, WorktreeHostEntryV12[]>();
  for (const row of rows)
    for (const taskId of ownersOf(row)) {
      const owned = tasks.get(taskId);
      if (owned === undefined) tasks.set(taskId, [row]);
      else owned.push(row);
    }
  return new Map(
    [...tasks].map(([taskId, owned]) => [
      taskId,
      keepItems(last.get(taskId) ?? [], owned),
    ]),
  );
}

interface LookedUp {
  readonly row: WorktreeHostEntryV12;
  readonly at: number;
}

/** The worktrees on this computer and the tasks that own them. */
export const taskWorktrees = perHome<WorktreePlane>((remote) => {
  const lookedUp = new Map<string, LookedUp>();
  const asked = new Set<string>();
  let listed: readonly WorktreeHostEntryV12[] = [];
  let readAt = -Infinity;
  let shown: AbortController | null = null;

  const plane = createPlane<TaskWorktrees>(NONE, () => {
    const mine = new AbortController();
    shown = mine;
    if (Date.now() - readAt >= STALE_MS)
      call(remote, "worktree.listAllForHost", LISTING, mine.signal).then(
        (answer) => {
          readAt = Date.now();
          listed = answer.worktrees;
          const paths = new Set(listed.map((row) => row.worktreePath));
          for (const path of [...lookedUp.keys()])
            if (!paths.has(path)) lookedUp.delete(path);
          publish();
        },
        (error: unknown) => {
          if (shown === mine)
            plane.set({ ...plane.get(), error: messageOf(error) });
        },
      );
    return () => {
      shown = null;
      mine.abort();
    };
  });

  function publish(): void {
    const last = plane.get();
    const rows = keepItems(
      last.rows,
      listed.map((row) => {
        const found = lookedUp.get(row.worktreePath)?.row;
        // The listing is newer about who owns a worktree.
        return found === undefined || found.owners === row.owners
          ? (found ?? row)
          : keepOwners(found, row);
      }),
    );
    if (rows !== last.rows || last.error !== null)
      plane.set({ rows, byTask: byTask(rows, last.byTask), error: null });
  }

  function keepOwners(
    found: WorktreeHostEntryV12,
    { worktreePath, owners }: WorktreeHostEntryV12,
  ): WorktreeHostEntryV12 {
    const row = { ...found, owners };
    const at = lookedUp.get(worktreePath)?.at ?? 0;
    lookedUp.set(worktreePath, { row, at });
    return row;
  }

  async function read(
    paths: readonly string[],
    signal: AbortSignal,
  ): Promise<void> {
    for (let from = 0; from < paths.length; from += LOOKUP_LIMIT) {
      const { worktrees } = await call(
        remote,
        "worktree.listAllForHost",
        {
          ...LISTING,
          includeActivity: true,
          activityPaths: paths.slice(from, from + LOOKUP_LIMIT),
        },
        signal,
      );
      for (const row of worktrees)
        lookedUp.set(row.worktreePath, { row, at: Date.now() });
      publish();
    }
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    lookUp(taskIds) {
      if (shown === null) return;
      const paths = listed.flatMap((row) => {
        const path = row.worktreePath;
        if (lookedUp.has(path) || asked.has(path)) return [];
        for (const taskId of ownersOf(row))
          if (taskIds.has(taskId)) return [path];
        return [];
      });
      if (paths.length === 0) return;
      for (const path of paths) asked.add(path);
      const settled = () => paths.forEach((path) => asked.delete(path));
      read(paths, shown.signal).then(settled, settled);
    },
    lookUpAll(signal) {
      const now = Date.now();
      const paths = listed.flatMap(({ worktreePath }) =>
        now - (lookedUp.get(worktreePath)?.at ?? -Infinity) < STALE_MS
          ? []
          : [worktreePath],
      );
      return read(paths, signal);
    },
  };
});
