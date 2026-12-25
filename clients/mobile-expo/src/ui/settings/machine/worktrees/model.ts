import type { WorktreeHostEntryV14 } from "@traycer/protocol/host/worktree-schemas";
import {
  classifyWorktreeTier,
  describeReviewReasons,
  WORKTREE_TIER_ORDER,
  type WorktreeTier,
} from "@traycer-clients/shared/worktree/classify-worktree";

export type Entry = WorktreeHostEntryV14 & { readonly gitUnreadable: boolean };

const DAY = 86_400_000;

export interface WorktreeRow {
  readonly path: string;
  /** The listed facts, or the fuller check's once it is at least as new. */
  readonly entry: Entry;
  /** The facts its state is read from. They may be older than the listing. */
  readonly known: Entry | null;
  readonly tier: WorktreeTier | null;
  /** `unavailable` still shows the last known state; `unknown` has none. */
  readonly check: "pending" | "ready" | "unavailable" | "unknown";
  /** The same for deleting, where facts kept from an earlier visit don't count. */
  readonly clearance: "pending" | "ready" | "unknown";
}

export interface Overlay {
  /** Null until the first answer. */
  readonly entry: Entry | null;
  /** Its checks ran out of retries. */
  readonly errored: boolean;
  /** Kept from an earlier visit and not checked again yet. */
  readonly remembered: boolean;
}

export const noOverlay: Overlay = {
  entry: null,
  errored: false,
  remembered: false,
};

export function rowOf(base: Entry, overlay: Overlay): WorktreeRow {
  const { entry: fuller, errored, remembered } = overlay;
  const accepted =
    fuller !== null &&
    base.resolvedAt !== null &&
    fuller.resolvedAt !== null &&
    fuller.resolvedAt >= base.resolvedAt;
  const known =
    fuller !== null &&
    fuller.resolvedAt !== null &&
    isSameWorktree(base, fuller)
      ? withActivity(base, fuller)
      : null;
  const missing = errored ? "unknown" : "pending";
  return {
    path: base.worktreePath,
    entry: accepted ? fuller : base,
    known,
    tier: known === null ? null : classifyWorktreeTier(known),
    check: known === null ? missing : errored ? "unavailable" : "ready",
    clearance: accepted && !remembered ? "ready" : missing,
  };
}

const built = new WeakMap<Entry, { overlay: Overlay; row: WorktreeRow }>();

/** The same row object until its facts change, so a list draws only what did. */
export function rowsOf(
  entries: readonly Entry[] | null,
  overlays: ReadonlyMap<string, Overlay>,
): readonly WorktreeRow[] {
  return (entries ?? []).map((base) => {
    const overlay = overlays.get(base.worktreePath) ?? noOverlay;
    const held = built.get(base);
    if (held?.overlay === overlay) return held.row;
    const row = rowOf(base, overlay);
    built.set(base, { overlay, row });
    return row;
  });
}

/** The listing answers cheap facts first, so only the known ones may differ. */
function isSameWorktree(base: Entry, fuller: Entry): boolean {
  if (
    base.createdAt !== null &&
    fuller.createdAt !== null &&
    base.createdAt !== fuller.createdAt
  )
    return false;
  const settled = base.resolvedAt !== null;
  if ((settled || base.branch !== null) && base.branch !== fuller.branch)
    return false;
  if (base.repoIdentifier === null) {
    if (settled && fuller.repoIdentifier !== null) return false;
    return base.repoLabel === fuller.repoLabel;
  }
  return (
    fuller.repoIdentifier !== null &&
    base.repoIdentifier.owner === fuller.repoIdentifier.owner &&
    base.repoIdentifier.repo === fuller.repoIdentifier.repo
  );
}

function withActivity(base: Entry, fuller: Entry): Entry {
  if (base.resolvedAt === null) return fuller;
  return {
    ...base,
    lastActivityAt: fuller.lastActivityAt,
    branchStatus: fuller.branchStatus,
    prState: fuller.prState,
    prNumber: fuller.prNumber,
    prUrl: fuller.prUrl,
    mergedHeadShaMatches: fuller.mergedHeadShaMatches,
    submodules: fuller.submodules,
    atBaseCommit: fuller.atBaseCommit,
    resolvedAt: fuller.resolvedAt,
  };
}

/** The host answers before its pull request lookup lands, so ask again. */
export function isCold(entry: Entry): boolean {
  if (entry.resolvedAt === null) return true;
  return (
    (entry.prState === null &&
      entry.repoIdentifier !== null &&
      entry.branch !== null &&
      !entry.atBaseCommit) ||
    entry.submodules.some((submodule) => submodule.prState === null)
  );
}

export function branchLabel(
  entry: Pick<Entry, "branch" | "gitUnreadable">,
): string {
  if (entry.gitUnreadable) return "unreadable";
  return entry.branch ?? "detached HEAD";
}

export function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? "" : "s"}`;
}

export function reviewReasons(row: WorktreeRow): readonly string[] {
  const { known, tier } = row;
  if (known === null || tier !== "review") return [];
  if (!known.gitUnreadable && known.branchStatus === null) return [];
  return describeReviewReasons(known);
}

export type SortMode = "newest" | "oldest";

export interface Narrowing {
  readonly search: string;
  readonly tiers: readonly WorktreeTier[];
  readonly inactiveDays: number | null;
}

export function hasFilters({ tiers, inactiveDays }: Narrowing): boolean {
  return tiers.length > 0 || inactiveDays !== null;
}

/**
 * The rows a search and filters leave. A row whose state or last activity is
 * not known yet stays out of a filtered list.
 */
export function narrow(
  rows: readonly WorktreeRow[],
  titles: ReadonlyMap<string, string>,
  narrowing: Narrowing,
  now: number,
): readonly WorktreeRow[] {
  const { tiers, inactiveDays } = narrowing;
  const needle = needleOf(narrowing);
  const cutoff = inactiveDays === null ? null : now - inactiveDays * DAY;
  return rows.filter((row) => {
    if (
      needle.length > 0 &&
      !wordsOf(row, titles).includes(needle) &&
      !pullRequestsOf(row).includes(needle)
    )
      return false;
    if (!hasFilters(narrowing)) return true;
    const { known, tier } = row;
    if (known === null || tier === null) return false;
    if (
      cutoff !== null &&
      (known.lastActivityAt === null || known.lastActivityAt > cutoff)
    )
      return false;
    return tiers.length === 0 || tiers.includes(tier);
  });
}

/** Rows a search could still find once their check lands. */
export function mayStillMatch(
  rows: readonly WorktreeRow[],
  titles: ReadonlyMap<string, string>,
  narrowing: Narrowing,
): number {
  const needle = needleOf(narrowing);
  const byNumber = needle === "#" || /^#?\d+$/.test(needle);
  return rows.filter(
    (row) =>
      row.check === "pending" &&
      (byNumber || wordsOf(row, titles).includes(needle)),
  ).length;
}

const needleOf = ({ search }: Narrowing) => search.trim().toLowerCase();

function wordsOf(
  { entry }: WorktreeRow,
  titles: ReadonlyMap<string, string>,
): string {
  return [
    entry.repoLabel,
    entry.branch ?? "",
    entry.gitUnreadable ? "unreadable" : "",
    entry.worktreePath,
    ...entry.owners.map((owner) => titles.get(owner.epicId) ?? ""),
  ]
    .join("\n")
    .toLowerCase();
}

function pullRequestsOf({ entry, known }: WorktreeRow): string {
  const { prNumber, submodules } = known ?? entry;
  return [prNumber, ...submodules.map((submodule) => submodule.prNumber)]
    .flatMap((number) => (number === null ? [] : [`#${number}`]))
    .join("\n");
}

/** The states to offer: those in the list, and any already picked. */
export function tiersToOffer(
  rows: readonly WorktreeRow[],
  picked: readonly WorktreeTier[],
): readonly WorktreeTier[] {
  const present = new Set<WorktreeTier | null>([
    ...rows.map((row) => row.tier),
    ...picked,
  ]);
  return WORKTREE_TIER_ORDER.filter((tier) => present.has(tier));
}

export interface RepositoryGroup {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly WorktreeRow[];
}

export function groupByRepository(
  rows: readonly WorktreeRow[],
  sort: SortMode,
): readonly RepositoryGroup[] {
  const groups = new Map<string, { label: string; rows: WorktreeRow[] }>();
  for (const row of rows) {
    const { repoIdentifier: repo, repoLabel } = row.entry;
    const key =
      repo === null ? `label:${repoLabel}` : `repo:${repo.owner}/${repo.repo}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { label: repoLabel, rows: [row] });
    else group.rows.push(row);
  }
  return [...groups].map(([key, group]) => ({
    key,
    label: group.label,
    rows: group.rows.sort((a, b) => byAge(a.entry, b.entry, sort)),
  }));
}

function byAge(a: Entry, b: Entry, sort: SortMode): number {
  if (a.createdAt === b.createdAt) return 0;
  if (a.createdAt === null) return 1;
  if (b.createdAt === null) return -1;
  return sort === "newest"
    ? b.createdAt - a.createdAt
    : a.createdAt - b.createdAt;
}

/** Why this row can't be deleted yet. */
export function isChecking({ entry, clearance }: WorktreeRow): boolean {
  if (clearance === "unknown") return false;
  return entry.resolvedAt === null || clearance === "pending";
}

export function canSelect(
  { entry, clearance, path }: WorktreeRow,
  deleting: ReadonlySet<string>,
): boolean {
  return (
    (entry.resolvedAt !== null || clearance === "unknown") &&
    !deleting.has(path)
  );
}

/** "Select all" leaves worktrees in use for the person to pick by hand. */
export function selectsWithAll(
  row: WorktreeRow,
  deleting: ReadonlySet<string>,
): boolean {
  return canSelect(row, deleting) && !row.entry.inUse;
}

export function checkingReason(rows: readonly WorktreeRow[]): string | null {
  const count = rows.filter(isChecking).length;
  if (count === 0) return null;
  return `${count} selected ${count === 1 ? "worktree is" : "worktrees are"} still checking status`;
}

export function nothingShown(
  rows: readonly WorktreeRow[],
  titles: ReadonlyMap<string, string>,
  narrowing: Narrowing,
): string {
  const { search, tiers, inactiveDays } = narrowing;
  if (search.trim().length > 0) {
    const checking = mayStillMatch(rows, titles, narrowing);
    return checking > 0
      ? `No matches yet - still checking ${plural(checking, "worktree")}.`
      : "No worktrees match your search.";
  }
  if (inactiveDays !== null)
    return tiers.length > 0
      ? "No worktrees match the selected filters."
      : `No worktrees have been inactive for ${plural(inactiveDays, "day")}.`;
  if (tiers.length > 0) return "No worktrees match the selected tier filters.";
  return "No worktrees found.";
}

/** What a filtered list leaves out because its state is not known. */
export function filterGaps(rows: readonly WorktreeRow[]): string | null {
  const checking = rows.filter((row) => row.check === "pending").length;
  const unavailable = rows.filter(
    (row) => row.check === "unknown" || row.check === "unavailable",
  ).length;
  const parts = [
    ...(checking > 0 ? [`Checking ${plural(checking, "worktree")}…`] : []),
    ...(unavailable > 0
      ? [`Status unavailable for ${plural(unavailable, "worktree")}.`]
      : []),
  ];
  return parts.length === 0 ? null : parts.join(" ");
}
