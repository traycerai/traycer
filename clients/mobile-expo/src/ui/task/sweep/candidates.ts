import type {
  EpicSweepWorktreeRow,
  EpicSweepWorktreeCandidatesResult,
} from "@/hooks/epic/use-epic-sweep-worktree-candidates-query";
import { sweepEligibleTier } from "@/lib/worktree/sweep-candidates";
import { classifyWorktreeTier } from "@traycer-clients/shared/worktree/classify-worktree";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import { call, type Remote } from "../../../live/directory/rpc";

export type SweepRow = EpicSweepWorktreeRow;
export type SweepRows = EpicSweepWorktreeCandidatesResult["rows"];
type Entry = SweepRow["entry"];

/** How many worktrees are asked at once who is working in them. */
const PARALLEL = 2;

/** The tasks' worktrees on this computer, found without checking any of them. */
export async function ownedPaths(
  remote: Remote,
  taskIds: ReadonlySet<string>,
): Promise<string[]> {
  const { worktrees } = await call(
    remote,
    "worktree.listAllForHost",
    {
      includeActivity: false,
      activityPaths: null,
      cursor: null,
      limit: null,
      forceRefresh: false,
    },
    null,
  );
  return worktrees
    .filter((entry) => ownedBy(entry, taskIds))
    .map((entry) => entry.worktreePath);
}

/**
 * The state of these worktrees. `fresh` reads the disk and GitHub again, which
 * can take many seconds, and is the only answer a removal may rest on.
 */
export async function readRows(
  remote: Remote,
  taskIds: ReadonlySet<string>,
  paths: string[],
  fresh: boolean,
): Promise<SweepRows> {
  if (paths.length === 0) return [];
  const { worktrees } = await call(
    remote,
    "worktree.listAllForHost",
    {
      includeActivity: true,
      activityPaths: paths,
      cursor: null,
      limit: null,
      forceRefresh: fresh,
    },
    null,
  );
  const owned = worktrees.filter((entry) => ownedBy(entry, taskIds));
  const holders = await holdersOf(
    remote,
    owned.filter((entry) => entry.inUse),
  );
  return owned.map((entry) =>
    rowOf(entry, taskIds, holders.get(entry.worktreePath) ?? []),
  );
}

function ownedBy(entry: Entry, taskIds: ReadonlySet<string>): boolean {
  return entry.owners.some((owner) => taskIds.has(owner.epicId));
}

/** A worktree whose holders cannot be read is left out, which means unknown. */
async function holdersOf(
  remote: Remote,
  inUse: readonly Entry[],
): Promise<ReadonlyMap<string, readonly WorktreeBusyHolder[]>> {
  const found = new Map<string, readonly WorktreeBusyHolder[]>();
  const queue = [...inUse];
  const next = async (): Promise<void> => {
    const entry = queue.shift();
    if (entry === undefined) return;
    const { worktreePath } = entry;
    const answer = await call(
      remote,
      "worktree.listHolders",
      { worktreePath, owner: null },
      null,
    ).catch(() => null);
    if (answer !== null) found.set(worktreePath, answer.holders);
    return next();
  };
  await Promise.all(Array.from({ length: PARALLEL }, next));
  return found;
}

/** The reference's `classifySweepRow`, with who is working there folded in. */
export function rowOf(
  entry: Entry,
  taskIds: ReadonlySet<string>,
  holders: readonly WorktreeBusyHolder[],
): SweepRow {
  const tier = classifyWorktreeTier(entry);
  const row = {
    entry,
    tier,
    defaultChecked: false,
    disabled: false,
    holders: [],
    holdersStatus: "none",
  } as const;
  if (entry.inUse)
    return {
      ...row,
      note: "in-use",
      holders,
      holdersStatus: holders.length > 0 ? "ready" : "unknown",
    };
  if (entry.resolvedAt === null)
    return { ...row, disabled: true, note: "checking" };
  if (entry.owners.some((owner) => !taskIds.has(owner.epicId)))
    return { ...row, note: "shared" };
  if (!sweepEligibleTier(tier)) return { ...row, note: "not-landed" };
  return { ...row, defaultChecked: true, note: null };
}
